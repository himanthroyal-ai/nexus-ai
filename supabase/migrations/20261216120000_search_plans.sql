-- NEXUS AI: the two searches, rewritten for a realistic amount of data (Phase 12, task 4).
-- Measured on the local stack with one heavy user (2,000 conversations, 40,000 messages,
-- 15,000 document passages) among 19 others: the same results in the same order, faster.
--
-- search_conversations: messages are ranked before they are grouped, so the sort holds ids and
-- ranks rather than whole messages (it spilled 14 MB to disk); and the conversations found by
-- title or by a message are gathered first, then read by id, instead of joining every
-- conversation to the matches (570,000 comparisons for 300 matches).
--
-- hybrid_search_chunks: both lists keep their best few as they are found, and only those are
-- numbered: before, every passage was numbered by distance (15 MB sorted on disk) and every
-- matching one by rank. Passages matching the words are found through the word index, one
-- language at a time.
--
-- Both keep their signature, so their grants stay as they are.

create or replace function public.search_conversations(p_query text, p_limit integer default 20)
returns table (
  id uuid,
  title text,
  pinned boolean,
  archived_at timestamptz,
  project_id uuid,
  model_preference text,
  created_at timestamptz,
  updated_at timestamptz,
  snippet text
)
language plpgsql
stable
set search_path = ''
as $function$
#variable_conflict use_column
declare
  v_uid uuid := (select auth.uid());
  v_query text := btrim(coalesce(p_query, ''));
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_tsquery tsquery;
  v_pattern text;
  v_headline text := format(
    'MaxFragments=1, MaxWords=20, MinWords=6, StartSel="%s", StopSel="%s"',
    chr(57344), chr(57345));
begin
  if v_uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if char_length(v_query) = 0 or char_length(v_query) > 200 then
    raise exception 'invalid_query' using errcode = '22023';
  end if;

  -- Quotes, OR and -word work as in web search engines; any input is valid.
  v_tsquery := websearch_to_tsquery('simple'::regconfig, v_query);
  -- The title contains the text typed. LIKE's own wildcards in it match literally.
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  with hits as (
    -- Ranked before grouping, so only ids and ranks are sorted, not the messages' words.
    select r.conversation_id, max(r.rank) as rank
    from (
      select m.conversation_id, ts_rank(m.fts, v_tsquery) as rank
      from public.messages m
      where m.owner_id = v_uid
        and m.fts @@ v_tsquery
        and m.role in ('user', 'assistant')
    ) r
    group by r.conversation_id
  ),
  -- The conversations found, by a message or by title; only those are then read (Phase 12).
  found as (
    select f.id, max(f.rank) as rank, bool_or(f.titled) as titled
    from (
      select h.conversation_id as id, h.rank, false as titled from hits h
      union all
      select c.id, 0, true from public.conversations c
      where c.owner_id = v_uid and c.title ilike v_pattern
    ) f
    group by f.id
  )
  select
    c.id, c.title, c.pinned, c.archived_at, c.project_id, c.model_preference,
    c.created_at, c.updated_at,
    (
      select ts_headline('simple'::regconfig, left(m.content, 20000), v_tsquery, v_headline)
      from public.messages m
      where m.conversation_id = c.id
        and m.fts @@ v_tsquery
        and m.role in ('user', 'assistant')
      order by ts_rank(m.fts, v_tsquery) desc, m.created_at desc
      limit 1
    )
  from found f
  join public.conversations c on c.id = f.id
  where c.archived_at is null
  -- Title matches first, then the best message matches, then the most recent.
  order by f.titled desc, f.rank desc, c.updated_at desc, c.id desc
  limit v_limit;
end;
$function$;

create or replace function public.hybrid_search_chunks(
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
  keyword_rank integer,
  semantic_rank integer,
  similarity real,
  score double precision
)
language plpgsql
stable
set search_path = ''
as $function$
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
  -- Each language's best passages through the owner's word index, then the best of those:
  -- only the few kept are numbered, not every passage that matches (Phase 12).
  keyword as (
    select b.id, row_number() over (order by b.rank desc, b.id) as rank_ix
    from queries q
    cross join lateral (
      select c.id, ts_rank(c.fts, q.query) as rank
      from public.document_chunks c
      where c.owner_id = v_uid
        and c.fts_config = q.fts_config
        and c.fts @@ q.query
        and c.document_id in (select s.id from scope s)
      order by rank desc, c.id
      limit v_count * 2
    ) b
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
      -- The nearest few, kept as they are found, before they are numbered (Phase 12).
      order by distance, c.id
      limit v_count * 2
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
$function$;
