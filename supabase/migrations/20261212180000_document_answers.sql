-- NEXUS AI: answers from documents (Phase 6; ARCHITECTURE §9, DATABASE_DESIGN §3.2).
-- With Docs on, a turn searches the user's documents as the user (hybrid_search_chunks), and
-- the answer cites the passages it used: finalize_turn saves those citations, numbered and
-- checked by the server, never by the model or a client.

-- ── conversations.private_context ─────────────────────────────────────────────────────────
-- An answer in the conversation was written with the user's memories or document passages in
-- its prompt, so the conversation's history now carries them: no later prompt of it, nor its
-- summary, goes to a provider that may train on prompts (ADR-016). Set by finalize_turn, never
-- cleared, and users can't change it.
alter table public.conversations
  add column private_context boolean not null default false;

-- ── private.turn_context: adds private_context ────────────────────────────────────────────
-- Same as before, plus the conversation's private_context.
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
    'private_context', c.private_context,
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

-- ── message_citations: a deleted passage leaves no copy behind ────────────────────────────
-- Deleting a document, through the server or the Data API, deletes its passages, and the key
-- clears each citation's chunk_id: its quote and its title go with it, as forgetting a memory
-- leaves no copy of its text. The citation stays, so the answer's [n] can say its source was
-- deleted.
create function private.forget_cited_passage()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.quote := null;
  new.title := null;
  return new;
end;
$$;
revoke execute on function private.forget_cited_passage() from public;

create trigger forget_cited_passage
  before update of chunk_id on public.message_citations
  for each row when (old.chunk_id is not null and new.chunk_id is null)
  execute function private.forget_cited_passage();

-- ── finalize_turn: document citations, checks and private context ─────────────────────────
-- Same as before, plus:
-- - p_citations may hold {source_type: 'chunk', chunk_id, ordinal, title, quote, verified}:
--   the passages the answer cited, numbered as in its prompt. A passage deleted while the answer
--   was written (or not the owner's) is saved without its link, title or quote, instead of
--   failing the answer;
-- - p_checks: what the server checked, as {items: [{id, label, status}]};
-- - p_private_context: the prompt that wrote the answer held the user's memories or document
--   passages; the conversation is then private context from now on.
drop function public.finalize_turn(uuid, uuid, text, text, jsonb, jsonb, jsonb);
create function public.finalize_turn(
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
         coalesce((c ->> 'verified')::boolean, false)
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
