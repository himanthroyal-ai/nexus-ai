-- Phase 4: free quota and fair share. Each user's daily message cap shrinks when the shared free
-- allowance runs low; titles and summaries are recorded in model_usage; and an hourly job rolls
-- model_usage up into model_usage_daily and keeps raw rows for 30 days (ARCHITECTURE §7, §11;
-- DATABASE_DESIGN §4).

-- ── Fair-share cap ────────────────────────────────────────────────────────────────────────
-- The full daily cap while at least half of today's free allowance is left. Below that, the cap
-- shrinks with the allowance, to no less than 10: the people who used the most stop first, and
-- everyone else can still ask. The API's ModelCoordinator measures the allowance left; null
-- means unknown, and keeps the full cap.
create function private.fair_share_cap(p_capacity_left real)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_capacity_left is null or p_capacity_left >= 0.5 then private.daily_message_cap()
    else least(
      private.daily_message_cap(),
      greatest(10, round(private.daily_message_cap() * greatest(p_capacity_left, 0) / 0.5)::integer)
    )
  end
$$;
revoke execute on function private.fair_share_cap(real) from public;
grant execute on function private.fair_share_cap(real) to authenticated, service_role;

-- ── The turn functions take the allowance left ────────────────────────────────────────────
-- A function's arguments can't change in place, so these three are replaced. Any caller may
-- pass any number, but only to lower their own cap: the full cap is always the ceiling.
drop function public.begin_turn(uuid, uuid, text);
drop function public.begin_regenerate(uuid, uuid);
drop function private.open_turn(uuid);

-- Same checks as before, plus the fair-share cap.
create function private.open_turn(p_conversation_id uuid, p_capacity_left real default null)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_sent integer;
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

  v_sent := coalesce((
    select u.messages from public.user_daily_usage u
    where u.user_id = v_uid and u.day = (now() at time zone 'utc')::date
  ), 0);
  if v_sent >= private.daily_message_cap() then
    raise exception 'daily_limit_reached' using errcode = 'P0001';
  end if;
  if v_sent >= private.fair_share_cap(p_capacity_left) then
    raise exception 'fair_share_limit_reached' using errcode = 'P0001';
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
revoke execute on function private.open_turn(uuid, real) from public;
grant execute on function private.open_turn(uuid, real) to authenticated, service_role;

-- Same as before, with p_capacity_left for the fair-share cap.
create function public.begin_turn(
  p_conversation_id uuid,
  p_parent_id uuid,
  p_content text,
  p_capacity_left real default null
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

  return private.turn_context(p_conversation_id, v_user_id, v_assistant_id);
end;
$$;
revoke execute on function public.begin_turn(uuid, uuid, text, real) from public, anon;
grant execute on function public.begin_turn(uuid, uuid, text, real) to authenticated, service_role;

-- Same as before, with p_capacity_left for the fair-share cap.
create function public.begin_regenerate(
  p_conversation_id uuid,
  p_assistant_id uuid,
  p_capacity_left real default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_assistant_id uuid;
begin
  perform private.open_turn(p_conversation_id, p_capacity_left);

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
revoke execute on function public.begin_regenerate(uuid, uuid, real) from public, anon;
grant execute on function public.begin_regenerate(uuid, uuid, real)
  to authenticated, service_role;

-- ── record_usage (system RPC): what titles and summaries cost ─────────────────────────────
-- One model_usage row per call, at most 8: {provider, model, purpose, input_tokens,
-- output_tokens, latency_ms, outcome}. Their tokens join the owner's daily usage; the message
-- count is left alone. Answers are recorded by finalize_turn.
create function public.record_usage(p_owner_id uuid, p_trace_id text, p_calls jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_tokens bigint;
begin
  if jsonb_typeof(p_calls) is distinct from 'array' then
    raise exception 'invalid_calls' using errcode = '22023';
  end if;

  with inserted as (
    insert into public.model_usage (
      owner_id, provider_id, model_id, purpose, input_tokens, output_tokens, latency_ms,
      outcome, trace_id
    )
    select p_owner_id, c.value ->> 'provider', c.value ->> 'model', c.value ->> 'purpose',
           coalesce((c.value ->> 'input_tokens')::integer, 0),
           coalesce((c.value ->> 'output_tokens')::integer, 0),
           (c.value ->> 'latency_ms')::integer, c.value ->> 'outcome', p_trace_id
    from jsonb_array_elements(p_calls) with ordinality as c (value, n)
    where c.n <= 8
    returning input_tokens + output_tokens as tokens
  )
  select coalesce(sum(i.tokens), 0) into v_tokens from inserted i;

  if v_tokens > 0 then
    insert into public.user_daily_usage (user_id, day, tokens)
    values (p_owner_id, (now() at time zone 'utc')::date, v_tokens)
    on conflict (user_id, day) do update
      set tokens = public.user_daily_usage.tokens + excluded.tokens;
  end if;
end;
$$;
revoke execute on function public.record_usage(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_usage(uuid, text, jsonb) to service_role;

-- ── rollup_usage (system RPC, hourly): daily totals, and 30 days of raw rows ──────────────
-- Recomputes the last three UTC days from model_usage, so a missed run or a late row is caught
-- up, then deletes raw rows older than 30 days. Errors are calls that failed (an outage, a limit
-- or a timeout); latencies are those of calls that answered. Returns counts for the logs.
create function public.rollup_usage()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_since timestamptz := ((now() at time zone 'utc')::date - 2)::timestamp at time zone 'utc';
  v_rows integer;
  v_purged integer;
begin
  insert into public.model_usage_daily (
    day, provider_id, model_id, purpose, requests, errors, input_tokens, output_tokens,
    p50_latency_ms, p95_latency_ms
  )
  select (u.created_at at time zone 'utc')::date, u.provider_id, u.model_id, u.purpose,
         count(*),
         count(*) filter (where u.outcome in ('error', 'rate_limited', 'timeout')),
         sum(u.input_tokens),
         sum(u.output_tokens),
         percentile_disc(0.5) within group (order by u.latency_ms)
           filter (where u.outcome in ('ok', 'fallback')),
         percentile_disc(0.95) within group (order by u.latency_ms)
           filter (where u.outcome in ('ok', 'fallback'))
  from public.model_usage u
  where u.created_at >= v_since
  group by 1, 2, 3, 4
  on conflict (day, provider_id, model_id, purpose) do update
    set requests = excluded.requests,
        errors = excluded.errors,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        p50_latency_ms = excluded.p50_latency_ms,
        p95_latency_ms = excluded.p95_latency_ms;
  get diagnostics v_rows = row_count;

  delete from public.model_usage where created_at < now() - interval '30 days';
  get diagnostics v_purged = row_count;

  return jsonb_build_object('rows', v_rows, 'purged', v_purged);
end;
$$;
revoke execute on function public.rollup_usage() from public, anon, authenticated;
grant execute on function public.rollup_usage() to service_role;
