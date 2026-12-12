-- Phase 4: model routing. A turn learns the model the user chose for the conversation, and
-- finalize_turn records each model call that failed before the answer, so fallbacks and
-- provider errors can be counted (ARCHITECTURE §7, §10).

-- ── private.turn_context: adds the conversation's chosen model ────────────────────────────
-- Same as before, plus model_preference (null means the user's default, then Auto).
create or replace function private.turn_context(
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
    'model_preference', c.model_preference,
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

-- ── finalize_turn: also records the calls that failed before the answer ───────────────────
-- p_usage may now carry `fallback_from` (the first model that failed) and `attempts`: one
-- object per failed call, {provider, model, outcome, latency_ms}. Each becomes a model_usage
-- row with no tokens. At most 8 are kept: a turn makes no more than 4 calls.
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
