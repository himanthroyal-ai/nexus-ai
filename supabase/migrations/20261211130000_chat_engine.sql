-- NEXUS AI: the chat engine (Phase 3). Regenerating answers, rolling summaries, the daily
-- fair-share cap, and closing answers left open by a turn that died (DATABASE_DESIGN §5).

-- ── Fair-share cap ────────────────────────────────────────────────────────────────────────
-- Messages each user may send per UTC day (FREE_TIER_MATRIX §5: 40 by default), so one user
-- cannot use up the shared free quota. Admin settings replace this constant in a later phase.
create function private.daily_message_cap()
returns integer
language sql
immutable
set search_path = ''
as $$ select 40 $$;
revoke execute on function private.daily_message_cap() from public;
grant execute on function private.daily_message_cap() to authenticated, service_role;

-- ── private.open_turn: the checks every turn starts with (runs as the caller) ─────────────
create function private.open_turn(p_conversation_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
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

  -- RLS hides other users' conversations, so they read as "not found".
  if not exists (select 1 from public.conversations c where c.id = p_conversation_id) then
    raise exception 'conversation_not_found' using errcode = 'P0002';
  end if;

  if coalesce((
    select u.messages from public.user_daily_usage u
    where u.user_id = v_uid and u.day = (now() at time zone 'utc')::date
  ), 0) >= private.daily_message_cap() then
    raise exception 'daily_limit_reached' using errcode = 'P0001';
  end if;

  -- The TurnRunner runs one turn at a time per conversation, so an answer still open when the
  -- next turn begins was left by a run that died. Close it rather than leave it "writing".
  update public.messages m
  set status = 'cancelled'
  where m.conversation_id = p_conversation_id
    and m.role = 'assistant'
    and m.status in ('pending', 'streaming');
end;
$$;
revoke execute on function private.open_turn(uuid) from public;
grant execute on function private.open_turn(uuid) to authenticated, service_role;

-- ── private.turn_context: what a turn needs, in one round trip (runs as the caller) ───────
-- The thread ends with the user message being answered. Only its latest 100 messages are
-- sent: far more than any context budget can hold.
create function private.turn_context(
  p_conversation_id uuid,
  p_user_message_id uuid,
  p_assistant_message_id uuid
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'user_message_id', p_user_message_id,
    'assistant_message_id', p_assistant_message_id,
    'title', c.title,
    'summary', c.summary,
    'summary_through_id', c.summary_through_id,
    'thread', (
      select coalesce(
        jsonb_agg(to_jsonb(t) - 'ordinality' - 'parts' order by t.ordinality), '[]'::jsonb)
      from (
        select * from public.get_thread(p_user_message_id) with ordinality
        order by ordinality desc
        limit 100
      ) t
    ),
    'preferences', (
      select to_jsonb(up) - 'user_id' - 'created_at' - 'updated_at'
      from public.user_preferences up
      where up.user_id = c.owner_id
    ),
    -- For the date and time in the system prompt.
    'timezone', (select p.timezone from public.profiles p where p.id = c.owner_id)
  )
  from public.conversations c
  where c.id = p_conversation_id;
$$;
revoke execute on function private.turn_context(uuid, uuid, uuid) from public;
grant execute on function private.turn_context(uuid, uuid, uuid) to authenticated, service_role;

-- ── begin_turn: now built on open_turn and turn_context ───────────────────────────────────
-- Same contract as before; the result gains title, summary_through_id and a bounded thread.
create or replace function public.begin_turn(
  p_conversation_id uuid,
  p_parent_id uuid,
  p_content text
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
  perform private.open_turn(p_conversation_id);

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

  return private.turn_context(p_conversation_id, v_user_id, v_assistant_id);
end;
$$;

-- ── begin_regenerate (user RPC): a new answer to the same question ────────────────────────
-- Adds a pending answer beside the old one (a sibling), so the old answer stays navigable.
create function public.begin_regenerate(p_conversation_id uuid, p_assistant_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_assistant_id uuid;
begin
  perform private.open_turn(p_conversation_id);

  -- The answer must be in this conversation and answer a user message.
  select q.id into v_user_id
  from public.messages a
  join public.messages q on q.id = a.parent_id and q.role = 'user'
  where a.id = p_assistant_id and a.conversation_id = p_conversation_id and a.role = 'assistant';
  if not found then
    raise exception 'message_not_found' using errcode = 'P0002';
  end if;

  insert into public.messages (conversation_id, parent_id, role, status)
  values (p_conversation_id, v_user_id, 'assistant', 'pending')
  returning id into v_assistant_id;

  update public.conversations set active_leaf_id = v_assistant_id where id = p_conversation_id;

  return private.turn_context(p_conversation_id, v_user_id, v_assistant_id);
end;
$$;
revoke execute on function public.begin_regenerate(uuid, uuid) from public, anon;
grant execute on function public.begin_regenerate(uuid, uuid) to authenticated, service_role;

-- ── finalize_turn: a failure that used no tokens no longer counts against the daily cap ───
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

-- ── save_summary (system RPC: secret key only) ────────────────────────────────────────────
-- Stores the rolling summary of a conversation's older turns. The summary is server-written:
-- users cannot edit it, so it cannot carry instructions into later prompts.
create function public.save_summary(
  p_owner_id uuid,
  p_conversation_id uuid,
  p_summary text,
  p_through_id uuid,
  p_token_count integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.conversations
  set summary = p_summary,
      summary_through_id = p_through_id,
      summary_token_count = p_token_count
  where id = p_conversation_id and owner_id = p_owner_id;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'P0002';
  end if;
end;
$$;
revoke execute on function public.save_summary(uuid, uuid, text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.save_summary(uuid, uuid, text, uuid, integer) to service_role;
