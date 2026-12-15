-- Citations across languages (Phase 9; known issue 13). The citation check compares words, so
-- it can't find a claim made in one language in a passage written in another. Such a citation
-- was saved as unconfirmed, which reads as "the answer may be wrong". It is now saved as not
-- checked: `verified` is null. Its numbers are still checked, whatever the language, so an
-- invented figure stays unconfirmed (false). Earlier citations keep their value.

alter table public.message_citations alter column verified drop not null;
comment on column public.message_citations.verified is
  'The claims citing it were found in the source: true; not found: false; null: not checked, '
  'as the source is in another language than the answer.';

-- ── finalize_turn: a citation sent with verified null keeps it ────────────────────────────
-- Same as before (20261212180000_document_answers.sql), except that an explicit null in
-- p_citations' verified is kept; a citation without the field (a memory's) is still false.
create or replace function public.finalize_turn(
  p_owner_id uuid,
  p_assistant_id uuid,
  p_content text,
  p_status text,
  p_citations jsonb default '[]'::jsonb,
  p_checks jsonb default null,
  p_usage jsonb default '{}'::jsonb,
  p_private_context boolean default false
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_input integer := coalesce((p_usage ->> 'input_tokens')::integer, 0);
  v_output integer := coalesce((p_usage ->> 'output_tokens')::integer, 0);
  v_conversation_id uuid;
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
    and status in ('pending', 'streaming')
  returning conversation_id into v_conversation_id;
  if not found then
    raise exception 'assistant_message_not_open' using errcode = 'P0002';
  end if;

  insert into public.message_citations (
    message_id, owner_id, ordinal, source_type, chunk_id, memory_id, url, title, quote, verified
  )
  select p_assistant_id, p_owner_id, (c ->> 'ordinal')::smallint, c ->> 'source_type',
         ch.id, (c ->> 'memory_id')::uuid, c ->> 'url',
         case when c ->> 'source_type' = 'chunk' and ch.id is null then null
              else c ->> 'title' end,
         case when c ->> 'source_type' = 'memory'
                or (c ->> 'source_type' = 'chunk' and ch.id is null) then null
              else c ->> 'quote' end,
         -- null when sent as null: the claim and its passage are in different languages.
         case when c ? 'verified' then (c ->> 'verified')::boolean else false end
  from jsonb_array_elements(coalesce(p_citations, '[]'::jsonb)) as c
  left join public.document_chunks ch
    on c ->> 'source_type' = 'chunk'
   and ch.id = (c ->> 'chunk_id')::uuid
   and ch.owner_id = p_owner_id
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

  if p_private_context then
    update public.conversations
    set private_context = true
    where id = v_conversation_id and owner_id = p_owner_id and not private_context;
  end if;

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
revoke execute on function public.finalize_turn(
  uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.finalize_turn(
  uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean) to service_role;
