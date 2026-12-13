-- NEXUS AI: the document store (Phase 6; DATABASE_DESIGN §3.4, §5, §7).
-- Documents are read in the browser. The server saves them through the functions below, which
-- keep each person within their limits, and the search finds passages by their words and their
-- meaning, in the caller's own documents only.
--
-- Limits (DOCUMENT_LIMITS in packages/shared):
-- - 25 documents and 3,000 passages per person. A failed document keeps no passages;
-- - 50 MB of files per person: Storage's free 1 GB is shared by everyone. A failed document's
--   file is deleted, so it doesn't count;
-- - 3,000 passages indexed per person per UTC day, adding a document again included: a fair
--   share of the free embedding allowance, which every user shares;
-- - 16 passages per batch, one batch at a time per document, and each passage embedded once
--   (claim_document_chunks).

-- ── document_chunks: headings count in search; passages that read like instructions ───────
-- A passage's heading path ("2 Methods › 2.1 Data") is searched too, and weighs more than its
-- text. Search reads every passage's words and vector, so both stay in the row: the vector as
-- it is, the words compressed, while the text moves out of the row first. At 3,000 passages
-- that halves a search's time. `flagged`: the server found the passage reads like instructions
-- to a model (SECURITY §6.4).
alter table public.document_chunks
  alter column fts set expression as (
    setweight(
      to_tsvector(private.text_search_config(fts_config), coalesce(heading_path, '')), 'A')
    || to_tsvector(private.text_search_config(fts_config), content)),
  alter column fts set storage main,
  alter column embedding set storage plain,
  add column flagged boolean not null default false;

-- batch_claimed_until: a batch of the document's passages is being embedded until then.
alter table public.documents
  add column flagged_chunks integer not null default 0 check (flagged_chunks >= 0),
  add column batch_claimed_until timestamptz;

-- Passages a person started indexing today (the daily limit above).
alter table public.user_daily_usage
  add column chunks_indexed integer not null default 0 check (chunks_indexed >= 0);

-- ── private.document_storage_path: where a document's file is kept ────────────────────────
-- {owner_id}/{document_id}/original.{extension}: a fixed name, so nothing a user typed reaches
-- a storage path. A download is given the document's filename instead.
create function private.document_storage_path(
  p_owner_id uuid,
  p_document_id uuid,
  p_mime_type text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_owner_id::text || '/' || p_document_id::text || '/original.' || case p_mime_type
    when 'application/pdf' then 'pdf'
    when 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then 'docx'
    when 'text/plain' then 'txt'
    when 'text/markdown' then 'md'
    when 'text/csv' then 'csv'
  end;
$$;
revoke execute on function private.document_storage_path(uuid, uuid, text) from public;
grant execute on function private.document_storage_path(uuid, uuid, text) to service_role;

-- ── create_document (system RPC): a document read in the browser ──────────────────────────
-- The Worker calls it with the reading's details, once it has checked them. The same file
-- (sha256) twice gives the same document, and `outcome` says what to do next:
-- - 'exists': it is ready; nothing to do;
-- - 'resumed': it is still being indexed, from the same reading. `stored` lists the ordinals
--   of the passages already saved, so only the others are sent;
-- - 'created': a new document, or a failed or differently read one started over under the same
--   id. The file and every passage are sent.
-- A start must fit the limits, or raises document_limit_reached, chunk_limit_reached,
-- storage_limit_reached or daily_chunk_limit_reached. Returns {document, outcome, stored}.
create function public.create_document(
  p_owner_id uuid,
  p_title text,
  p_filename text,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256 text,
  p_parser text,
  p_page_count integer,
  p_language text,
  p_fts_config text,
  p_chunk_count integer,
  p_token_count integer
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_doc public.documents;
  v_exists boolean;
  v_id uuid := gen_random_uuid();
  v_today date := (now() at time zone 'utc')::date;
begin
  -- One start at a time per person, so two uploads can't both take the last free place.
  perform pg_advisory_xact_lock(hashtextextended('nexus.documents:' || p_owner_id::text, 0));

  -- As for chat: documents wait until the person has confirmed 18+ and accepted the terms.
  if not exists (
    select 1 from public.profiles p
    where p.id = p_owner_id and p.age_confirmed_at is not null and p.terms_accepted_at is not null
  ) then
    raise exception 'onboarding_required' using errcode = 'P0001';
  end if;

  if p_chunk_count is null or p_chunk_count not between 1 and 3000 then
    raise exception 'invalid_document' using errcode = '22023';
  end if;

  select d.* into v_doc
  from public.documents d
  where d.owner_id = p_owner_id and d.sha256 = p_sha256
  for update;
  v_exists := found;

  if v_exists and v_doc.status = 'ready' then
    return jsonb_build_object(
      'document', to_jsonb(v_doc), 'outcome', 'exists', 'stored', '[]'::jsonb);
  end if;

  if v_exists and v_doc.status <> 'failed'
     and v_doc.chunk_count = p_chunk_count
     and v_doc.parser is not distinct from p_parser
     and v_doc.fts_config = p_fts_config then
    return jsonb_build_object(
      'document', to_jsonb(v_doc), 'outcome', 'resumed',
      'stored', coalesce(
        (select jsonb_agg(c.ordinal order by c.ordinal)
         from public.document_chunks c where c.document_id = v_doc.id),
        '[]'::jsonb));
  end if;

  -- A document started over gives up the passages it held.
  if not v_exists
     and (select count(*) from public.documents d where d.owner_id = p_owner_id) >= 25 then
    raise exception 'document_limit_reached' using errcode = 'P0001';
  end if;
  if coalesce(
       (select sum(d.chunk_count) from public.documents d
        where d.owner_id = p_owner_id and d.status <> 'failed'
          and d.id is distinct from v_doc.id),
       0) + p_chunk_count > 3000 then
    raise exception 'chunk_limit_reached' using errcode = 'P0001';
  end if;
  if coalesce(
       (select sum(d.size_bytes) from public.documents d
        where d.owner_id = p_owner_id and d.status <> 'failed'
          and d.id is distinct from v_doc.id),
       0) + p_size_bytes > 52428800 then
    raise exception 'storage_limit_reached' using errcode = 'P0001';
  end if;
  if coalesce(
       (select u.chunks_indexed from public.user_daily_usage u
        where u.user_id = p_owner_id and u.day = v_today),
       0) + p_chunk_count > 3000 then
    raise exception 'daily_chunk_limit_reached' using errcode = 'P0001';
  end if;

  if v_exists then
    delete from public.document_chunks c where c.document_id = v_doc.id;
    update public.documents d
    set title = p_title, filename = p_filename, mime_type = p_mime_type,
        size_bytes = p_size_bytes,
        storage_path = private.document_storage_path(p_owner_id, d.id, p_mime_type),
        status = 'uploaded', error = null, parser = p_parser, page_count = p_page_count,
        language = p_language, fts_config = p_fts_config, chunk_count = p_chunk_count,
        token_count = p_token_count, flagged_chunks = 0, batch_claimed_until = null
    where d.id = v_doc.id
    returning d.* into v_doc;
  else
    insert into public.documents (
      id, owner_id, title, filename, mime_type, size_bytes, sha256, storage_path, parser,
      page_count, language, fts_config, chunk_count, token_count
    )
    values (
      v_id, p_owner_id, p_title, p_filename, p_mime_type, p_size_bytes, p_sha256,
      private.document_storage_path(p_owner_id, v_id, p_mime_type), p_parser,
      p_page_count, p_language, p_fts_config, p_chunk_count, p_token_count
    )
    returning * into v_doc;
  end if;

  insert into public.user_daily_usage (user_id, day, chunks_indexed)
  values (p_owner_id, v_today, p_chunk_count)
  on conflict (user_id, day) do update
    set chunks_indexed = public.user_daily_usage.chunks_indexed + excluded.chunks_indexed;

  return jsonb_build_object(
    'document', to_jsonb(v_doc), 'outcome', 'created', 'stored', '[]'::jsonb);
end;
$$;
revoke execute on function public.create_document(
  uuid, text, text, text, bigint, text, text, integer, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.create_document(
  uuid, text, text, text, bigint, text, text, integer, text, text, integer, integer)
  to service_role;

-- ── claim_document_chunks (system RPC): a batch about to be embedded ──────────────────────
-- The Worker calls it before it embeds a batch: it returns which of p_ordinals the document
-- still lacks, with the document's title and how many passages it has, and claims the document
-- for 30 seconds, until insert_document_chunks saves the batch or release_document_chunks lets
-- it go. Another batch meanwhile raises document_busy. So no passage is embedded twice, even
-- by batches sent at once, and indexing stays within the passages reserved for the day. When
-- every passage is in, nothing is claimed. Returns {title, stored, missing}.
create function public.claim_document_chunks(
  p_owner_id uuid,
  p_document_id uuid,
  p_ordinals integer[]
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_doc public.documents;
  v_missing integer[];
  v_stored integer;
begin
  if p_ordinals is null or cardinality(p_ordinals) not between 1 and 16 then
    raise exception 'invalid_chunks' using errcode = '22023';
  end if;

  select d.* into v_doc
  from public.documents d
  where d.id = p_document_id and d.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if v_doc.status not in ('uploaded', 'embedding') then
    raise exception 'document_not_open' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from unnest(p_ordinals) as o (n)
    where o.n is null or o.n < 0 or o.n >= v_doc.chunk_count
  ) or (select count(distinct o.n) from unnest(p_ordinals) as o (n)) < cardinality(p_ordinals)
  then
    raise exception 'invalid_chunks' using errcode = '22023';
  end if;
  if v_doc.batch_claimed_until > now() then
    raise exception 'document_busy' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(o.n order by o.n), '{}') into v_missing
  from unnest(p_ordinals) as o (n)
  where not exists (
    select 1 from public.document_chunks c where c.document_id = v_doc.id and c.ordinal = o.n
  );
  select count(*)::integer into v_stored
  from public.document_chunks c where c.document_id = v_doc.id;

  if cardinality(v_missing) > 0 then
    update public.documents d set batch_claimed_until = now() + interval '30 seconds'
    where d.id = v_doc.id;
  end if;
  return jsonb_build_object(
    'title', v_doc.title, 'stored', v_stored, 'missing', to_jsonb(v_missing));
end;
$$;
revoke execute on function public.claim_document_chunks(uuid, uuid, integer[])
  from public, anon, authenticated;
grant execute on function public.claim_document_chunks(uuid, uuid, integer[]) to service_role;

-- ── insert_document_chunks (system RPC): a batch of passages with their embeddings ────────
-- p_chunks: 1 to 16 of {ordinal, content, token_count, page_start, page_end, heading_path,
-- char_start, char_end, flagged, embedding}, the vectors by p_model. Ordinals run from 0 to the
-- document's chunk_count - 1. Sending one again replaces it, so a batch can be retried and an
-- interrupted upload resumed. The document must still be open (not ready or failed), and one
-- document's vectors all come from one model. Saving ends the document's claim. Returns how
-- many passages the document has.
create function public.insert_document_chunks(
  p_owner_id uuid,
  p_document_id uuid,
  p_model text,
  p_chunks jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_doc public.documents;
  v_count integer;
begin
  if jsonb_typeof(p_chunks) is distinct from 'array'
     or jsonb_array_length(p_chunks) not between 1 and 16
     or p_model is null then
    raise exception 'invalid_chunks' using errcode = '22023';
  end if;

  -- Locked, so batches for one document are saved one at a time.
  select d.* into v_doc
  from public.documents d
  where d.id = p_document_id and d.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if v_doc.status not in ('uploaded', 'embedding') then
    raise exception 'document_not_open' using errcode = 'P0001';
  end if;

  -- Every passage has text, a vector and an ordinal within the document, once per batch.
  if exists (
    select 1
    from jsonb_array_elements(p_chunks) as c
    where case
      when jsonb_typeof(c -> 'content') is distinct from 'string' then true
      when jsonb_typeof(c -> 'embedding') is distinct from 'string' then true
      when jsonb_typeof(c -> 'ordinal') is distinct from 'number' then true
      when c ->> 'ordinal' !~ '^[0-9]{1,4}$' then true
      else (c ->> 'ordinal')::integer >= v_doc.chunk_count
    end
  ) or (
    select count(distinct c ->> 'ordinal') from jsonb_array_elements(p_chunks) as c
  ) < jsonb_array_length(p_chunks) then
    raise exception 'invalid_chunks' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.document_chunks c
    where c.document_id = v_doc.id and c.embedding_model is distinct from p_model
  ) then
    raise exception 'embedding_model_changed' using errcode = 'P0001';
  end if;

  insert into public.document_chunks (
    document_id, owner_id, ordinal, content, token_count, page_start, page_end, heading_path,
    char_start, char_end, fts_config, embedding, embedding_model, flagged
  )
  select v_doc.id, p_owner_id, (c ->> 'ordinal')::integer, c ->> 'content',
         (c ->> 'token_count')::integer, (c ->> 'page_start')::integer,
         (c ->> 'page_end')::integer, c ->> 'heading_path', (c ->> 'char_start')::integer,
         (c ->> 'char_end')::integer, v_doc.fts_config,
         (c ->> 'embedding')::extensions.halfvec(512), p_model,
         coalesce((c ->> 'flagged')::boolean, false)
  from jsonb_array_elements(p_chunks) as c
  on conflict (document_id, ordinal) do update
    set content = excluded.content,
        token_count = excluded.token_count,
        page_start = excluded.page_start,
        page_end = excluded.page_end,
        heading_path = excluded.heading_path,
        char_start = excluded.char_start,
        char_end = excluded.char_end,
        embedding = excluded.embedding,
        flagged = excluded.flagged;

  -- Every batch moves updated_at on: the hourly cleanup treats a document without progress
  -- for a day as abandoned.
  update public.documents d set status = 'embedding', batch_claimed_until = null
  where d.id = v_doc.id;

  select count(*)::integer into v_count
  from public.document_chunks c where c.document_id = v_doc.id;
  return v_count;
end;
$$;
revoke execute on function public.insert_document_chunks(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_document_chunks(uuid, uuid, text, jsonb)
  to service_role;

-- ── release_document_chunks (system RPC): a claimed batch that wasn’t saved ───────────────
-- After embedding a claimed batch failed, the document's next batch may start straight away,
-- rather than when the claim runs out.
create function public.release_document_chunks(p_owner_id uuid, p_document_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.documents d set batch_claimed_until = null
  where d.id = p_document_id and d.owner_id = p_owner_id and d.batch_claimed_until is not null;
$$;
revoke execute on function public.release_document_chunks(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.release_document_chunks(uuid, uuid) to service_role;

-- ── finish_document (system RPC): every passage is in ─────────────────────────────────────
-- The document becomes ready, so search finds it, with its passages' token count and how many
-- of them read like instructions. Raises document_incomplete while any passage is missing.
-- Finishing a ready document again changes nothing. Returns the document.
create function public.finish_document(p_owner_id uuid, p_document_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_doc public.documents;
  v_stored integer;
  v_tokens integer;
  v_flagged integer;
begin
  select d.* into v_doc
  from public.documents d
  where d.id = p_document_id and d.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if v_doc.status = 'ready' then
    return to_jsonb(v_doc);
  end if;
  if v_doc.status not in ('uploaded', 'embedding') then
    raise exception 'document_not_open' using errcode = 'P0001';
  end if;

  -- Ordinals are unique and below chunk_count, so the count tells whether any is missing.
  select count(*)::integer, coalesce(sum(c.token_count), 0)::integer,
         (count(*) filter (where c.flagged))::integer
  into v_stored, v_tokens, v_flagged
  from public.document_chunks c
  where c.document_id = v_doc.id;
  if v_stored < v_doc.chunk_count then
    raise exception 'document_incomplete' using errcode = 'P0001';
  end if;

  update public.documents d
  set status = 'ready', error = null, token_count = v_tokens, flagged_chunks = v_flagged
  where d.id = v_doc.id
  returning d.* into v_doc;

  insert into public.user_daily_usage (user_id, day, documents_ingested)
  values (p_owner_id, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update
    set documents_ingested = public.user_daily_usage.documents_ingested + 1;

  return to_jsonb(v_doc);
end;
$$;
revoke execute on function public.finish_document(uuid, uuid) from public, anon, authenticated;
grant execute on function public.finish_document(uuid, uuid) to service_role;

-- ── fail_document (system RPC): indexing can't go on ──────────────────────────────────────
-- p_error: a short code the app explains (the file that arrived doesn't match, say), never a
-- message with details. The passages saved so far go, and no longer count against the limit.
-- The document stays, with its error, until it is deleted or added again. A ready document
-- can't fail. Returns the document.
create function public.fail_document(p_owner_id uuid, p_document_id uuid, p_error text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_doc public.documents;
begin
  if p_error is null or p_error !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'invalid_error' using errcode = '22023';
  end if;

  select d.* into v_doc
  from public.documents d
  where d.id = p_document_id and d.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if v_doc.status = 'ready' then
    raise exception 'document_not_open' using errcode = 'P0001';
  end if;

  delete from public.document_chunks c where c.document_id = v_doc.id;
  update public.documents d
  set status = 'failed', error = p_error, flagged_chunks = 0, batch_claimed_until = null
  where d.id = v_doc.id
  returning d.* into v_doc;
  return to_jsonb(v_doc);
end;
$$;
revoke execute on function public.fail_document(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.fail_document(uuid, uuid, text) to service_role;

-- ── private.any_words_query: a question's words, as one search language reads them ────────
-- A question rarely has all its words in one passage, so any of them matches, and the rank
-- favours passages with more of them (DEVELOPMENT_STATUS deviation 23). Its first 64 words at
-- most; null when it has none the language counts (only words like "the").
create function private.any_words_query(p_config text, p_text text)
returns tsquery
language sql
immutable
parallel safe
set search_path = ''
as $$
  select string_agg(
           '''' || replace(replace(w.lexeme, '\', '\\'), '''', '''''') || '''', ' | '
           order by w.lexeme)::tsquery
  from (
    select t.lexeme
    from unnest(to_tsvector(private.text_search_config(p_config), coalesce(p_text, ''))) as t
    order by t.positions[1], t.lexeme
    limit 64
  ) w;
$$;
revoke execute on function private.any_words_query(text, text) from public;
grant execute on function private.any_words_query(text, text) to authenticated;

-- ── hybrid_search_chunks: passages for a question ─────────────────────────────────────────
-- Two candidate lists over the caller's ready documents (all of them, or those in
-- p_document_ids and in the knowledge bases p_kb_ids): passages with the question's words
-- (full text, in each document's language), and those nearest its embedding (exact cosine
-- distance, vectors of p_embedding_model only; DATABASE_DESIGN §5: no global index). They are
-- fused by Reciprocal Rank Fusion: each list adds weight / (p_rrf_k + rank). Each list keeps
-- twice p_match_count (at most 50), and the best p_match_count come back, with what citations
-- need and each one's similarity to the question, those found by words alone included, for the
-- relevance floor. The Worker reranks them. Either list may be left out: no embedding, or no
-- text.
-- Security invoker: row-level security keeps it to the caller's own rows.
-- Measured with 3,000 passages, a person's limit: 5 to 10 ms. The materialized steps keep it
-- there: the question becomes a query once per language, not once per passage, and only the
-- passages that come back are read in full.
create function public.hybrid_search_chunks(
  p_query_text text,
  p_query_embedding extensions.halfvec(512) default null,
  p_embedding_model text default null,
  p_document_ids uuid[] default null,
  p_kb_ids uuid[] default null,
  p_match_count integer default 20,
  p_rrf_k integer default 60,
  p_semantic_weight real default 1,
  p_keyword_weight real default 1
)
returns table (
  chunk_id uuid,
  document_id uuid,
  document_title text,
  mime_type text,
  language text,
  ordinal integer,
  content text,
  heading_path text,
  page_start integer,
  page_end integer,
  char_start integer,
  char_end integer,
  token_count integer,
  flagged boolean,
  -- Its place in each list, from 1; null when it isn't in that list.
  keyword_rank integer,
  semantic_rank integer,
  -- Cosine similarity to the question's embedding, from -1 to 1; null without one, or for a
  -- passage embedded by another model.
  similarity real,
  score double precision
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := (select auth.uid());
  v_query text := btrim(coalesce(p_query_text, ''));
  v_count integer := least(greatest(coalesce(p_match_count, 20), 1), 50);
  v_k integer := least(greatest(coalesce(p_rrf_k, 60), 1), 1000);
  v_semantic double precision := greatest(coalesce(p_semantic_weight, 1), 0);
  v_keyword double precision := greatest(coalesce(p_keyword_weight, 1), 0);
begin
  if v_uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if char_length(v_query) > 4000
     or (v_query = '' and p_query_embedding is null)
     or (p_query_embedding is not null and p_embedding_model is null)
     or cardinality(p_document_ids) > 100
     or cardinality(p_kb_ids) > 100 then
    raise exception 'invalid_query' using errcode = '22023';
  end if;

  return query
  with scope as (
    select d.id, d.title, d.mime_type, d.language, d.fts_config
    from public.documents d
    where d.owner_id = v_uid
      and d.status = 'ready'
      and ((p_document_ids is null and p_kb_ids is null)
           or d.id = any (p_document_ids)
           or exists (
             select 1 from public.knowledge_base_documents kd
             where kd.document_id = d.id and kd.knowledge_base_id = any (p_kb_ids)))
  ),
  queries as materialized (
    select l.fts_config, private.any_words_query(l.fts_config, v_query) as query
    from (select distinct s.fts_config from scope s) l
  ),
  keyword as (
    select c.id, row_number() over (order by ts_rank(c.fts, q.query) desc, c.id) as rank_ix
    from public.document_chunks c
    join scope s on s.id = c.document_id
    join queries q on q.fts_config = c.fts_config
    where c.owner_id = v_uid and c.fts @@ q.query
    order by rank_ix
    limit v_count * 2
  ),
  semantic as (
    select n.id, (1 - n.distance)::real as similarity,
           row_number() over (order by n.distance, n.id) as rank_ix
    from (
      select c.id, c.embedding operator(extensions.<=>) p_query_embedding as distance
      from public.document_chunks c
      join scope s on s.id = c.document_id
      where p_query_embedding is not null
        and c.owner_id = v_uid
        and c.embedding is not null
        and c.embedding_model = p_embedding_model
    ) n
    order by rank_ix
    limit v_count * 2
  ),
  fused as materialized (
    select coalesce(k.id, m.id) as id, k.rank_ix as keyword_ix, m.rank_ix as semantic_ix,
           m.similarity,
           coalesce(v_keyword / (v_k + k.rank_ix), 0)
             + coalesce(v_semantic / (v_k + m.rank_ix), 0) as rrf
    from keyword k
    full join semantic m on m.id = k.id
    order by rrf desc, semantic_ix nulls last, keyword_ix nulls last, id
    limit v_count
  )
  select c.id, c.document_id, s.title, s.mime_type, s.language, c.ordinal, c.content,
         c.heading_path, c.page_start, c.page_end, c.char_start, c.char_end, c.token_count,
         c.flagged, f.keyword_ix::integer, f.semantic_ix::integer,
         coalesce(f.similarity,
                  case when c.embedding_model = p_embedding_model
                       then (1 - (c.embedding operator(extensions.<=>) p_query_embedding))::real
                  end),
         f.rrf
  from fused f
  join public.document_chunks c on c.id = f.id
  join scope s on s.id = c.document_id
  order by f.rrf desc, f.semantic_ix nulls last, f.keyword_ix nulls last, c.id
  limit v_count;
end;
$$;
revoke execute on function public.hybrid_search_chunks(
  text, extensions.halfvec, text, uuid[], uuid[], integer, integer, real, real)
  from public, anon;
grant execute on function public.hybrid_search_chunks(
  text, extensions.halfvec, text, uuid[], uuid[], integer, integer, real, real)
  to authenticated;
