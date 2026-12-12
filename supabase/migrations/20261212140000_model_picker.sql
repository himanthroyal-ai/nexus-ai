-- Phase 4: the model picker, the fallback notice and the usage meter. An answer keeps the
-- fallback the user was told of, so a reload shows it too; and users can read today's messages
-- against the cap that applies now (ARCHITECTURE §7; UI_DESIGN §4, §5).

-- ── Answers keep their fallback notice ────────────────────────────────────────────────────
-- The model the user chose (or the router first picked), and why another one wrote the answer:
-- the reasons of FallbackReasonSchema in packages/shared.
alter table public.messages
  add column fallback_from text check (char_length(fallback_from) between 1 and 128),
  add column fallback_reason text check (fallback_reason in (
    'rate_limited', 'timeout', 'unavailable', 'too_long', 'unsupported', 'no_consent', 'region',
    'private_context'
  )),
  add constraint messages_fallback_pair check ((fallback_from is null) = (fallback_reason is null));

-- ── finalize_turn: also saves the notice ──────────────────────────────────────────────────
-- p_usage may now carry `fallback_notice`, {from, reason}: the first fallback the stream showed.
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
    message_id, owner_id, ordinal, source_type, chunk_id, url, title, quote, verified
  )
  select p_assistant_id, p_owner_id, (c ->> 'ordinal')::smallint, c ->> 'source_type',
         (c ->> 'chunk_id')::uuid, c ->> 'url', c ->> 'title', c ->> 'quote',
         coalesce((c ->> 'verified')::boolean, false)
  from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) as c;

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

-- ── daily_usage: today's messages against the cap ─────────────────────────────────────────
-- For the sidebar's meter. p_capacity_left as in begin_turn: the share of today's free capacity
-- left, which the API's ModelCoordinator measures; null keeps the full cap.
create function public.daily_usage(p_capacity_left real default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'messages', coalesce((
      select u.messages from public.user_daily_usage u
      where u.user_id = (select auth.uid()) and u.day = (now() at time zone 'utc')::date
    ), 0),
    'cap', private.fair_share_cap(p_capacity_left),
    'full_cap', private.daily_message_cap()
  )
$$;
revoke execute on function public.daily_usage(real) from public, anon;
grant execute on function public.daily_usage(real) to authenticated;
