-- NEXUS AI: chat-turn functions (DATABASE_DESIGN §5). Phase 2 skeletons:
-- begin_turn gains memory and document candidates in Phases 5–6, and the agent and
-- retrieval functions arrive with their phases.

-- ── get_thread: the visible branch, root first ────────────────────────────────────────────
create function public.get_thread(p_leaf_id uuid)
returns table (
  id uuid,
  parent_id uuid,
  role text,
  content text,
  parts jsonb,
  status text,
  provider text,
  model text,
  created_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  with recursive path (id, parent_id, depth) as (
    select m.id, m.parent_id, 0
    from public.messages m
    where m.id = p_leaf_id
    union all
    select m.id, m.parent_id, p.depth + 1
    from public.messages m
    join path p on m.id = p.parent_id
    where p.depth < 10000
  )
  select m.id, m.parent_id, m.role, m.content, m.parts, m.status, m.provider, m.model, m.created_at
  from path p
  join public.messages m on m.id = p.id
  order by p.depth desc;
$$;
revoke execute on function public.get_thread(uuid) from public, anon;
grant execute on function public.get_thread(uuid) to authenticated, service_role;

-- ── begin_turn (user RPC: runs with the caller's JWT, so RLS applies) ─────────────────────
-- Inserts the user message and an assistant placeholder, makes the placeholder the active
-- leaf, and returns everything the turn needs in one round trip.
create function public.begin_turn(p_conversation_id uuid, p_parent_id uuid, p_content text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_summary text;
  v_parent_role text;
  v_user_id uuid;
  v_assistant_id uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;

  -- Chat waits until the user has confirmed 18+ and accepted the terms.
  if not exists (
    select 1 from public.profiles p
    where p.id = v_uid and p.age_confirmed_at is not null and p.terms_accepted_at is not null
  ) then
    raise exception 'onboarding_required' using errcode = 'P0001';
  end if;

  if p_content is null or btrim(p_content) = '' then
    raise exception 'empty_message' using errcode = '22023';
  end if;

  -- RLS hides other users' conversations, so they read as "not found".
  select c.summary into v_summary from public.conversations c where c.id = p_conversation_id;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'P0002';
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

  return jsonb_build_object(
    'user_message_id', v_user_id,
    'assistant_message_id', v_assistant_id,
    'thread', (
      select coalesce(jsonb_agg(to_jsonb(t) - 'ordinality' order by t.ordinality), '[]'::jsonb)
      from public.get_thread(v_user_id) with ordinality as t
    ),
    'summary', v_summary,
    'preferences', (
      select to_jsonb(up) - 'user_id' - 'created_at' - 'updated_at'
      from public.user_preferences up
      where up.user_id = v_uid
    )
  );
end;
$$;
revoke execute on function public.begin_turn(uuid, uuid, text) from public, anon;
grant execute on function public.begin_turn(uuid, uuid, text) to authenticated, service_role;

-- ── finalize_turn (system RPC: secret key only) ───────────────────────────────────────────
-- Completes the assistant message, writes citations, model usage and the user's daily counters
-- in one transaction. The owner id comes from the verified JWT, never from the request.
--   p_usage: { provider, model, input_tokens, output_tokens, latency_ms, trace_id, outcome,
--              fallback_from, error_code }
create function public.finalize_turn(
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
      checks = p_checks
  where id = p_assistant_id
    and owner_id = p_owner_id
    and role = 'assistant'
    and status in ('pending', 'streaming');
  if not found then
    raise exception 'assistant_message_not_open' using errcode = 'P0002';
  end if;

  insert into public.message_citations (
    message_id, owner_id, ordinal, source_type, chunk_id, url, title, quote, verified
  )
  select p_assistant_id, p_owner_id, (c ->> 'ordinal')::smallint, c ->> 'source_type',
         (c ->> 'chunk_id')::uuid, c ->> 'url', c ->> 'title', c ->> 'quote',
         coalesce((c ->> 'verified')::boolean, false)
  from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) as c;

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

  insert into public.user_daily_usage (user_id, day, messages, tokens)
  values (p_owner_id, (now() at time zone 'utc')::date, 1, v_input + v_output)
  on conflict (user_id, day) do update
    set messages = public.user_daily_usage.messages + 1,
        tokens = public.user_daily_usage.tokens + excluded.tokens;
end;
$$;
revoke execute on function public.finalize_turn(uuid, uuid, text, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.finalize_turn(uuid, uuid, text, text, jsonb, jsonb, jsonb)
  to service_role;
