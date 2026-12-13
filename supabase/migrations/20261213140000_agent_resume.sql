-- NEXUS AI: carrying agent runs on (Phase 7; ARCHITECTURE §5.3, DATABASE_DESIGN §12).
-- A run's later requests need the prompt its first one had: the conversation before its
-- answer, the user's settings, and the memories the prompt held. resume_agent_run returns
-- them with the run, in the same round trip, and only in the run's own conversation.

-- ── agent_runs.memory_ids ─────────────────────────────────────────────────────────────────
-- The memories the run's prompt holds, best first. Its later requests hold the same ones,
-- less any the user forgets meanwhile. Not granted to users, like the run's state.
alter table public.agent_runs
  add column memory_ids uuid[] not null default '{}' check (cardinality(memory_ids) <= 20);

-- ── agent_checkpoint: also saves memory_ids ───────────────────────────────────────────────
-- Same as before, plus p_run.memory_ids, which the first checkpoint gives.
create or replace function public.agent_checkpoint(
  p_owner_id uuid,
  p_run_id uuid,
  p_run jsonb,
  p_steps jsonb default '[]'::jsonb,
  p_answer text default null
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status text := p_run ->> 'status';
  v_ended boolean := v_status in ('succeeded', 'failed', 'cancelled');
  -- A run waits for approval on exactly one step, and only while it awaits approval.
  v_must_wait integer := case when v_status = 'awaiting_approval' then 1 else 0 end;
  v_run public.agent_runs;
  v_waiting integer;
begin
  if p_owner_id is null or p_run_id is null
     or jsonb_typeof(p_run) is distinct from 'object'
     or v_status is null
     or v_status not in (
       'running', 'awaiting_approval', 'paused', 'succeeded', 'failed', 'cancelled')
     or jsonb_typeof(p_steps) is distinct from 'array'
     or jsonb_array_length(p_steps) > 50 then
    raise exception 'invalid_checkpoint' using errcode = '22023';
  end if;

  select * into v_run from public.agent_runs r where r.id = p_run_id for update;
  if not found then
    -- The first checkpoint starts the run, for the owner's answer still being written.
    if not exists (
      select 1 from public.messages m
      where m.id = (p_run ->> 'message_id')::uuid
        and m.conversation_id = (p_run ->> 'conversation_id')::uuid
        and m.owner_id = p_owner_id
        and m.role = 'assistant'
        and m.status in ('pending', 'streaming')
    ) then
      raise exception 'answer_not_open' using errcode = 'P0001';
    end if;
    insert into public.agent_runs (
      id, owner_id, conversation_id, message_id, goal, trace_id, max_iterations, status)
    values (
      p_run_id, p_owner_id, (p_run ->> 'conversation_id')::uuid,
      (p_run ->> 'message_id')::uuid, p_run ->> 'goal', p_run ->> 'trace_id',
      coalesce((p_run ->> 'max_iterations')::integer, 8), 'running');
  elsif v_run.owner_id is distinct from p_owner_id then
    raise exception 'run_not_found' using errcode = 'P0002';
  elsif v_run.status in ('succeeded', 'failed', 'cancelled') then
    return v_run.status;
  elsif v_run.status in ('awaiting_approval', 'paused') then
    -- Waiting for the user or the next request: resume_agent_run carries it on first.
    raise exception 'run_not_running' using errcode = 'P0001';
  end if;

  insert into public.tool_executions as e (
    run_id, owner_id, step, kind, tool_id, tool_name, call_id, input, output, summary, action,
    status, error_code, error, latency_ms)
  select p_run_id, p_owner_id, s.step, coalesce(s.kind, 'tool'), d.id,
         case when coalesce(s.kind, 'tool') = 'tool' and d.id is null then s.tool end,
         s.call_id, coalesce(s.input, '{}'::jsonb), s.output, s.summary, s.action,
         coalesce(s.status, 'running'), s.error_code, s.error, s.latency_ms
  from jsonb_to_recordset(p_steps) as s(
    step integer, kind text, tool text, call_id text, input jsonb, output jsonb, summary text,
    action text, status text, error_code text, error text, latency_ms integer)
  left join public.tool_definitions d on coalesce(s.kind, 'tool') = 'tool' and d.id = s.tool
  on conflict (run_id, step) do update set
    input = excluded.input, output = excluded.output, summary = excluded.summary,
    action = coalesce(excluded.action, e.action), status = excluded.status,
    error_code = excluded.error_code, error = excluded.error, latency_ms = excluded.latency_ms
  -- A step that ended stays as it ended.
  where e.status in ('running', 'awaiting_approval');

  if v_ended then
    update public.tool_executions e
    set status = 'cancelled', error_code = 'cancelled'
    where e.run_id = p_run_id and e.status in ('running', 'awaiting_approval');
  end if;

  select count(*) into v_waiting
  from public.tool_executions e
  where e.run_id = p_run_id and e.status = 'awaiting_approval';
  if v_waiting <> v_must_wait then
    raise exception 'invalid_checkpoint' using errcode = '22023',
      detail = 'A run waits for approval on exactly one step, and only then.';
  end if;

  update public.agent_runs r set
    status = v_status,
    plan = case when p_run ? 'plan' then nullif(p_run -> 'plan', 'null'::jsonb) else r.plan end,
    iterations = coalesce((p_run ->> 'iterations')::integer, r.iterations),
    tool_calls = coalesce((p_run ->> 'tool_calls')::integer, r.tool_calls),
    passage_ids = case
      when p_run ? 'passage_ids' then array(
        select t.id::uuid
        from jsonb_array_elements_text(p_run -> 'passage_ids') with ordinality as t(id, n)
        order by t.n)
      else r.passage_ids end,
    memory_ids = case
      when p_run ? 'memory_ids' then array(
        select t.id::uuid
        from jsonb_array_elements_text(p_run -> 'memory_ids') with ordinality as t(id, n)
        order by t.n)
      else r.memory_ids end,
    state = case
      when v_ended then null
      when p_run ? 'state' then nullif(p_run -> 'state', 'null'::jsonb)
      else r.state end,
    error_code = coalesce(p_run ->> 'error_code', r.error_code),
    finished_at = case when v_ended then now() end
  where r.id = p_run_id
  returning * into v_run;

  if p_answer is not null then
    update public.messages m
    set content = left(p_answer, 100000)
    where m.id = v_run.message_id and m.status in ('pending', 'streaming');
  end if;
  return v_run.status;
end;
$$;

-- ── resume_agent_run: in the run's conversation, with the turn's context ──────────────────
-- Same as before, plus:
-- - p_conversation_id: the conversation the request names, which must be the run's. Turns of a
--   conversation run one at a time, so a run carries on only through its own.
-- - `context`: what begin_turn returned for the run's answer (the conversation, its thread up
--   to the question, the user's settings), with the memories of memory_ids that are still live
--   and in use, in that order. They are kept as the run first ranked them, so each has
--   similarity 0: nothing compares them to the message again.
drop function public.resume_agent_run(uuid, uuid, text);
create function public.resume_agent_run(
  p_owner_id uuid,
  p_conversation_id uuid,
  p_run_id uuid,
  p_decision text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run public.agent_runs;
  v_step public.tool_executions;
begin
  select * into v_run
  from public.agent_runs r
  where r.id = p_run_id and r.owner_id = p_owner_id
    and r.conversation_id = p_conversation_id
  for update;
  if not found then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  if v_run.status = 'awaiting_approval' then
    if p_decision is null or p_decision not in ('approve', 'deny') then
      raise exception 'decision_required' using errcode = 'P0001';
    end if;
    update public.tool_executions e
    set status = case p_decision when 'approve' then 'running' else 'denied' end,
        approved_at = case p_decision when 'approve' then now() end,
        error_code = case p_decision when 'deny' then 'denied' end
    where e.run_id = p_run_id and e.status = 'awaiting_approval'
    returning * into v_step;
  elsif v_run.status = 'paused' then
    if p_decision is not null then
      raise exception 'nothing_to_decide' using errcode = 'P0001';
    end if;
  else
    raise exception 'run_not_resumable' using errcode = 'P0001';
  end if;

  update public.agent_runs r set status = 'running'
  where r.id = p_run_id
  returning * into v_run;

  return jsonb_build_object(
    'run', to_jsonb(v_run) - 'owner_id',
    'decided', case when v_step.id is null then null else jsonb_build_object(
      'step', v_step.step, 'tool', coalesce(v_step.tool_id, v_step.tool_name),
      'call_id', v_step.call_id, 'input', v_step.input, 'action', v_step.action,
      'status', v_step.status) end,
    -- The owner's passages that still exist: a deleted one leaves a gap in the numbers.
    'passages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'n', p.n, 'chunk_id', c.id, 'document_id', d.id, 'document_title', d.title,
        'mime_type', d.mime_type, 'language', d.language, 'ordinal', c.ordinal,
        'content', c.content, 'heading_path', c.heading_path, 'page_start', c.page_start,
        'page_end', c.page_end, 'flagged', c.flagged) order by p.n)
      from unnest(v_run.passage_ids) with ordinality as p(chunk_id, n)
      join public.document_chunks c on c.id = p.chunk_id and c.owner_id = p_owner_id
      join public.documents d on d.id = c.document_id
    ), '[]'::jsonb),
    'context', private.turn_context(
      v_run.conversation_id,
      (select m.parent_id from public.messages m where m.id = v_run.message_id),
      v_run.message_id
    ) || jsonb_build_object('memories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', mi.id, 'kind', mi.kind, 'content', mi.content, 'importance', mi.importance,
        'pinned', mi.pinned, 'standing', (mi.kind in ('preference', 'instruction') or mi.pinned),
        'similarity', 0, 'created_at', mi.created_at, 'last_accessed_at', mi.last_accessed_at)
        order by p.n)
      from unnest(v_run.memory_ids) with ordinality as p(memory_id, n)
      join public.memory_items mi on mi.id = p.memory_id and mi.owner_id = p_owner_id
      where mi.superseded_by is null
        and (mi.expires_at is null or mi.expires_at > now())
        and exists (
          select 1 from public.user_preferences up
          where up.user_id = p_owner_id and up.memory_enabled
        )
    ), '[]'::jsonb)));
end;
$$;
revoke execute on function public.resume_agent_run(uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.resume_agent_run(uuid, uuid, uuid, text) to service_role;

-- ── save_memories: also a memory the user asked for ───────────────────────────────────────
-- Same as before, plus p_asked: the user asked for these memories and approved their exact
-- words (the agent's save_memory tool), so automatic remembering being off doesn't stop them.
-- Memory being off still does.
drop function public.save_memories(uuid, uuid, uuid, text, jsonb, real);
create function public.save_memories(
  p_owner_id uuid,
  p_conversation_id uuid,
  p_message_id uuid,
  p_model text,
  p_memories jsonb,
  p_duplicate_similarity real default 0.98,
  p_asked boolean default false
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
    where up.user_id = p_owner_id and up.memory_enabled
      and (p_asked or up.memory_auto_extract)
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
revoke execute on function public.save_memories(uuid, uuid, uuid, text, jsonb, real, boolean)
  from public, anon, authenticated;
grant execute on function public.save_memories(uuid, uuid, uuid, text, jsonb, real, boolean)
  to service_role;
