-- NEXUS AI: the memory engine (Phase 5; ARCHITECTURE §9, DATABASE_DESIGN §3.3).
-- A turn looks up the user's memories with its message's embedding; after the answer, the
-- server saves what was worth remembering; each answer records the memories it used.

-- ── message_citations.memory_id: the memories an answer used ──────────────────────────────
-- Memory citations hold no quote, and deleting the memory clears the link: forgetting a
-- memory leaves no copy of its text behind. Their ordinals start at 101, after any [n] marks.
alter table public.message_citations
  add column memory_id uuid,
  add constraint message_citations_memory_fk foreign key (memory_id, owner_id)
    references public.memory_items (id, owner_id) on delete set null (memory_id),
  add constraint message_citations_memory_quote check (source_type <> 'memory' or quote is null);
create index message_citations_memory_idx on public.message_citations (memory_id)
  where memory_id is not null;

-- ── forgetting a memory forgets the versions it replaced ──────────────────────────────────
-- Otherwise, with "Lives in Pune" replaced by "Lives in Mumbai", forgetting Mumbai would bring
-- Pune back. A cascading key, not a trigger: its deletes run after the statement's own, so
-- forgetting everything, or the purge, can delete both versions at once.
alter table public.memory_items
  drop constraint memory_items_superseded_by_owner_id_fkey,
  add constraint memory_items_superseded_by_owner_id_fkey foreign key (superseded_by, owner_id)
    references public.memory_items (id, owner_id) on delete cascade;

-- ── private.memory_candidates: the caller memories nearest a query ────────────────────────
-- Exact cosine search over the caller's own memories (DATABASE_DESIGN §5: no global index),
-- skipping replaced and expired ones and vectors of another embedding model: the p_count
-- nearest, and up to p_count standing ones (preferences, instructions and pinned memories),
-- which apply to every answer however unlike the message they are. Nothing while the caller's
-- memory is off. The ranking itself is done in code (packages/core/src/memory/ranking.ts).
create function private.memory_candidates(
  p_query extensions.halfvec(512),
  p_model text,
  p_count integer
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(to_jsonb(m) - 'near_rank' - 'standing_rank' order by m.similarity desc, m.id),
    '[]'::jsonb)
  from (
    select c.*
    from (
      select mi.id, mi.kind, mi.content, mi.importance, mi.confidence, mi.pinned,
             mi.access_count, mi.last_accessed_at, mi.created_at, mi.expires_at,
             (mi.kind in ('preference', 'instruction') or mi.pinned) as standing,
             (1 - (mi.embedding operator(extensions.<=>) p_query))::real as similarity,
             row_number() over (
               order by mi.embedding operator(extensions.<=>) p_query, mi.id) as near_rank,
             row_number() over (
               partition by (mi.kind in ('preference', 'instruction') or mi.pinned)
               order by mi.pinned desc, mi.importance desc, mi.created_at desc, mi.id
             ) as standing_rank
      from public.memory_items mi
      where mi.owner_id = (select auth.uid())
        and mi.superseded_by is null
        and mi.embedding is not null
        and mi.embedding_model = p_model
        and (mi.expires_at is null or mi.expires_at > now())
        and exists (
          select 1 from public.user_preferences up
          where up.user_id = (select auth.uid()) and up.memory_enabled
        )
    ) c
    where c.near_rank <= least(greatest(coalesce(p_count, 0), 0), 20)
       or (c.standing and c.standing_rank <= least(greatest(coalesce(p_count, 0), 0), 20))
  ) m;
$$;
revoke execute on function private.memory_candidates(extensions.halfvec, text, integer)
  from public;
grant execute on function private.memory_candidates(extensions.halfvec, text, integer)
  to authenticated;

-- ── match_memories: for a regenerated answer ──────────────────────────────────────────────
-- Its question is known only once begin_regenerate has run, so its lookup comes after.
create function public.match_memories(
  p_query extensions.halfvec(512),
  p_model text,
  p_count integer default 8
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.memory_candidates(p_query, p_model, p_count);
$$;
revoke execute on function public.match_memories(extensions.halfvec, text, integer)
  from public, anon;
grant execute on function public.match_memories(extensions.halfvec, text, integer)
  to authenticated;

-- ── begin_turn: also looks up memories ────────────────────────────────────────────────────
-- Same as before, plus p_query_embedding: the message's embedding by p_embedding_model. With
-- both, and memory on, the result's `memories` lists the nearest 8 (ARCHITECTURE §9).
drop function public.begin_turn(uuid, uuid, text, real);
create function public.begin_turn(
  p_conversation_id uuid,
  p_parent_id uuid,
  p_content text,
  p_capacity_left real default null,
  p_query_embedding extensions.halfvec(512) default null,
  p_embedding_model text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_parent_role text;
  v_user_id uuid;
  v_assistant_id uuid;
begin
  perform private.open_turn(p_conversation_id, p_capacity_left);

  if p_content is null or btrim(p_content) = '' then
    raise exception 'empty_message' using errcode = '22023';
  end if;

  -- A user message follows an assistant message (or starts the conversation).
  if p_parent_id is not null then
    select m.role into v_parent_role
    from public.messages m
    where m.id = p_parent_id and m.conversation_id = p_conversation_id;
    if not found then
      raise exception 'parent_not_found' using errcode = 'P0002';
    end if;
    if v_parent_role <> 'assistant' then
      raise exception 'parent_must_be_assistant' using errcode = '22023';
    end if;
  end if;

  insert into public.messages (conversation_id, parent_id, role, content, status)
  values (p_conversation_id, p_parent_id, 'user', p_content, 'complete')
  returning id into v_user_id;

  insert into public.messages (conversation_id, parent_id, role, status)
  values (p_conversation_id, v_user_id, 'assistant', 'pending')
  returning id into v_assistant_id;

  update public.conversations set active_leaf_id = v_assistant_id where id = p_conversation_id;

  return private.turn_context(p_conversation_id, v_user_id, v_assistant_id)
    || jsonb_build_object('memories', case
         when p_query_embedding is null or p_embedding_model is null then '[]'::jsonb
         else private.memory_candidates(p_query_embedding, p_embedding_model, 8)
       end);
end;
$$;
revoke execute on function public.begin_turn(uuid, uuid, text, real, extensions.halfvec, text)
  from public, anon;
grant execute on function public.begin_turn(uuid, uuid, text, real, extensions.halfvec, text)
  to authenticated, service_role;

-- ── save_memories (system RPC): what a turn found worth remembering ───────────────────────
-- p_memories: at most 3 of {action: 'add' | 'update', target_id (for an update), kind, content,
-- importance, confidence, embedding}, with p_model's vectors, already screened by the memory
-- policy in code (packages/core/src/memory/policy.ts). In one transaction:
-- - add: a live memory with the same text, or at least p_duplicate_similarity alike, is
--   reinforced instead: its importance and confidence rise, and an episodic one lives on.
--   Similarity alone can't tell a repeat from a contradiction (measured with EmbeddingGemma 2:
--   "Has a dog named Bruno" and "Has a cat named Bruno" are 0.95 alike), so the default only
--   catches near-identical text; the extraction model decides the rest;
-- - update: the new memory replaces the target, which stays as history until it expires;
-- - nothing is saved while the owner's memory or automatic remembering is off, and no new
--   memory once they keep 500.
-- Returns {added, reinforced, superseded, refused: [reasons]}.
create function public.save_memories(
  p_owner_id uuid,
  p_conversation_id uuid,
  p_message_id uuid,
  p_model text,
  p_memories jsonb,
  p_duplicate_similarity real default 0.98
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item jsonb;
  v_action text;
  v_embedding extensions.halfvec(512);
  v_existing uuid;
  v_target uuid;
  v_new uuid;
  v_active integer;
  v_added integer := 0;
  v_reinforced integer := 0;
  v_superseded integer := 0;
  v_refused text[] := array[]::text[];
begin
  if jsonb_typeof(p_memories) is distinct from 'array' or jsonb_array_length(p_memories) > 3 then
    raise exception 'invalid_memories' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.user_preferences up
    where up.user_id = p_owner_id and up.memory_enabled and up.memory_auto_extract
  ) then
    return jsonb_build_object(
      'added', 0, 'reinforced', 0, 'superseded', 0,
      'refused', coalesce(
        (select jsonb_agg('memory_off'::text) from jsonb_array_elements(p_memories)),
        '[]'::jsonb));
  end if;

  for v_item in select value from jsonb_array_elements(p_memories) loop
    v_action := v_item ->> 'action';
    v_embedding := (v_item ->> 'embedding')::extensions.halfvec(512);

    if v_action = 'update' then
      select mi.id into v_target
      from public.memory_items mi
      where mi.id = (v_item ->> 'target_id')::uuid
        and mi.owner_id = p_owner_id
        and mi.superseded_by is null;
      if not found then
        v_refused := v_refused || 'unknown_target'::text;
        continue;
      end if;
    elsif v_action = 'add' then
      select mi.id into v_existing
      from public.memory_items mi
      where mi.owner_id = p_owner_id
        and mi.superseded_by is null
        and (mi.expires_at is null or mi.expires_at > now())
        and (lower(mi.content) = lower(v_item ->> 'content')
             or (mi.embedding_model = p_model
                 and 1 - (mi.embedding operator(extensions.<=>) v_embedding)
                     >= p_duplicate_similarity))
      order by mi.embedding operator(extensions.<=>) v_embedding nulls last, mi.id
      limit 1;
      if found then
        update public.memory_items mi
        set importance = greatest(mi.importance, (v_item ->> 'importance')::real),
            confidence = greatest(mi.confidence, (v_item ->> 'confidence')::real),
            expires_at = case when mi.kind = 'episodic'
                              then greatest(mi.expires_at, now() + interval '90 days')
                              else mi.expires_at end
        where mi.id = v_existing;
        v_reinforced := v_reinforced + 1;
        continue;
      end if;

      select count(*) into v_active
      from public.memory_items mi
      where mi.owner_id = p_owner_id and mi.superseded_by is null;
      if v_active >= 500 then
        v_refused := v_refused || 'limit'::text;
        continue;
      end if;
    else
      v_refused := v_refused || 'invalid_action'::text;
      continue;
    end if;

    insert into public.memory_items (
      owner_id, kind, content, embedding, embedding_model, importance, confidence,
      source_conversation_id, source_message_id, expires_at
    )
    values (
      p_owner_id, v_item ->> 'kind', v_item ->> 'content', v_embedding, p_model,
      (v_item ->> 'importance')::real, (v_item ->> 'confidence')::real,
      p_conversation_id, p_message_id,
      case when v_item ->> 'kind' = 'episodic' then now() + interval '90 days' end
    )
    returning id into v_new;

    if v_action = 'update' then
      update public.memory_items mi
      set superseded_by = v_new,
          expires_at = least(coalesce(mi.expires_at, 'infinity'), now() + interval '90 days')
      where mi.id = v_target;
      v_superseded := v_superseded + 1;
    else
      v_added := v_added + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'added', v_added, 'reinforced', v_reinforced, 'superseded', v_superseded,
    'refused', to_jsonb(v_refused));
end;
$$;
revoke execute on function public.save_memories(uuid, uuid, uuid, text, jsonb, real)
  from public, anon, authenticated;
grant execute on function public.save_memories(uuid, uuid, uuid, text, jsonb, real)
  to service_role;

-- ── forget_memories (system RPC): the memory manager deletes ──────────────────────────────
-- Deletes one of the owner's memories, or all of them (p_memory_id null: "forget everything"),
-- and records it in the audit log (SECURITY §11): how many, never what. The versions a memory
-- replaced go with it. Returns how many memories the user had asked to forget (0: not theirs,
-- or already gone).
create function public.forget_memories(p_owner_id uuid, p_memory_id uuid default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  with gone as (
    delete from public.memory_items mi
    where mi.owner_id = p_owner_id
      and (p_memory_id is null or mi.id = p_memory_id)
    returning 1
  )
  select count(*)::integer into v_count from gone;

  if v_count > 0 then
    insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
    values (
      p_owner_id,
      case when p_memory_id is null then 'memory.delete_all' else 'memory.delete' end,
      'memory', coalesce(p_memory_id, p_owner_id)::text, jsonb_build_object('count', v_count));
  end if;
  return v_count;
end;
$$;
revoke execute on function public.forget_memories(uuid, uuid) from public, anon, authenticated;
grant execute on function public.forget_memories(uuid, uuid) to service_role;

-- ── purge_expired_memories (system RPC): the hourly job ───────────────────────────────────
-- Episodic memories past their 90 days, and replaced versions past theirs. Returns how many.
create function public.purge_expired_memories()
returns integer
language sql
security invoker
set search_path = ''
as $$
  with gone as (
    delete from public.memory_items where expires_at <= now() returning 1
  )
  select count(*)::integer from gone;
$$;
revoke execute on function public.purge_expired_memories() from public, anon, authenticated;
grant execute on function public.purge_expired_memories() to service_role;

-- ── finalize_turn: also records the memories an answer used ───────────────────────────────
-- p_citations may now hold {source_type: 'memory', memory_id, ordinal} (no quote). Those
-- memories count one more use, and an episodic one lives another 90 days.
create or replace function public.finalize_turn(
  p_owner_id uuid,
  p_assistant_id uuid,
  p_content text,
  p_status text,
  p_citations jsonb default '[]'::jsonb,
  p_checks jsonb default null,
  p_usage jsonb default '{}'::jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_input integer := coalesce((p_usage ->> 'input_tokens')::integer, 0);
  v_output integer := coalesce((p_usage ->> 'output_tokens')::integer, 0);
  v_counts boolean;
begin
  if p_status is null or p_status not in ('complete', 'error', 'cancelled') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  update public.messages
  set content = coalesce(p_content, ''),
      status = p_status,
      error_code = p_usage ->> 'error_code',
      provider = p_usage ->> 'provider',
      model = p_usage ->> 'model',
      input_tokens = v_input,
      output_tokens = v_output,
      latency_ms = (p_usage ->> 'latency_ms')::integer,
      trace_id = p_usage ->> 'trace_id',
      checks = p_checks,
      fallback_from = p_usage -> 'fallback_notice' ->> 'from',
      fallback_reason = p_usage -> 'fallback_notice' ->> 'reason'
  where id = p_assistant_id
    and owner_id = p_owner_id
    and role = 'assistant'
    and status in ('pending', 'streaming');
  if not found then
    raise exception 'assistant_message_not_open' using errcode = 'P0002';
  end if;

  insert into public.message_citations (
    message_id, owner_id, ordinal, source_type, chunk_id, memory_id, url, title, quote, verified
  )
  select p_assistant_id, p_owner_id, (c ->> 'ordinal')::smallint, c ->> 'source_type',
         (c ->> 'chunk_id')::uuid, (c ->> 'memory_id')::uuid, c ->> 'url', c ->> 'title',
         case when c ->> 'source_type' = 'memory' then null else c ->> 'quote' end,
         coalesce((c ->> 'verified')::boolean, false)
  from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) as c
  -- A memory deleted while the answer was written is left out.
  where c ->> 'source_type' is distinct from 'memory'
     or exists (
       select 1 from public.memory_items mi
       where mi.id = (c ->> 'memory_id')::uuid and mi.owner_id = p_owner_id
     );

  -- Memories the answer used came up again: counted, and an episodic one lives on.
  update public.memory_items mi
  set access_count = mi.access_count + 1,
      last_accessed_at = now(),
      expires_at = case when mi.kind = 'episodic'
                        then greatest(mi.expires_at, now() + interval '90 days')
                        else mi.expires_at end
  where mi.owner_id = p_owner_id
    and mi.id in (
      select (c ->> 'memory_id')::uuid
      from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) as c
      where c ->> 'source_type' = 'memory'
    );

  if jsonb_typeof(p_usage -> 'attempts') = 'array' then
    insert into public.model_usage (
      owner_id, provider_id, model_id, purpose, input_tokens, output_tokens, latency_ms,
      outcome, trace_id
    )
    select p_owner_id, a.value ->> 'provider', a.value ->> 'model', 'chat', 0, 0,
           (a.value ->> 'latency_ms')::integer, a.value ->> 'outcome', p_usage ->> 'trace_id'
    from jsonb_array_elements(p_usage -> 'attempts') with ordinality as a (value, n)
    where a.n <= 8;
  end if;

  if p_usage ? 'provider' and p_usage ? 'model' then
    insert into public.model_usage (
      owner_id, provider_id, model_id, purpose, input_tokens, output_tokens, latency_ms,
      outcome, fallback_from, trace_id
    )
    values (
      p_owner_id, p_usage ->> 'provider', p_usage ->> 'model', 'chat', v_input, v_output,
      (p_usage ->> 'latency_ms')::integer,
      coalesce(p_usage ->> 'outcome', case when p_status = 'error' then 'error' else 'ok' end),
      p_usage ->> 'fallback_from', p_usage ->> 'trace_id'
    );
  end if;

  -- An answer counts against the daily cap unless it failed without using any tokens
  -- (an outage or a provider limit is not the user's to pay for).
  v_counts := p_status <> 'error' or v_input + v_output > 0;
  insert into public.user_daily_usage (user_id, day, messages, tokens)
  values (p_owner_id, (now() at time zone 'utc')::date, case when v_counts then 1 else 0 end,
          v_input + v_output)
  on conflict (user_id, day) do update
    set messages = public.user_daily_usage.messages + excluded.messages,
        tokens = public.user_daily_usage.tokens + excluded.tokens;
end;
$$;
