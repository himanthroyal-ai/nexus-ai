-- NEXUS AI: limits on what a signed-in person can write straight through the Data API
-- (Phase 10, task 10; SECURITY §8).
--
-- Task 3 capped conversations, projects, knowledge bases and documents, but two tables a
-- signed-in person may insert into had no cap at all when written directly with their own
-- token, skipping the API:
--   - messages: the turn functions write them with the person's rights (security invoker),
--     so the right to insert stays; but a script could insert user messages of up to 100,000
--     characters, as many as it liked, and fill the shared database (500 MB on the free plan);
--   - memory_items: the server saves memories with its own key (`save_memories`, which keeps
--     to 500), so a person's own insert is never the app's path, and was uncounted.
--
-- The limits apply to the person's own token (role `authenticated`); the server's key is
-- trusted and has its own checks.

-- ── messages ──────────────────────────────────────────────────────────────────────────────
-- A user's message is at most what the API takes (MESSAGE_MAX_CHARS, 32,000); answers keep
-- the column's 100,000.
alter table public.messages
  add constraint messages_user_content_length
  check (role <> 'user' or char_length(content) <= 32000);

-- Counting today's messages needs them by owner and time.
create index messages_owner_created_idx on public.messages (owner_id, created_at);

-- Per UTC day: 100 user messages and 500 messages in all. The day's 40 answers (each a user
-- message and an answer, regenerated answers adding more) stay well inside, so only a script
-- writing past the API meets them. Two inserts at once take turns.
create function private.limit_messages()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_day timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  v_user integer;
  v_all integer;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('nexus.messages:' || new.owner_id::text, 0));
  select count(*) filter (where m.role = 'user'), count(*)
    into v_user, v_all
    from public.messages m
   where m.owner_id = new.owner_id and m.created_at >= v_day;
  if v_all >= 500 or (new.role = 'user' and v_user >= 100) then
    raise exception 'message_write_limit_reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function private.limit_messages() from public;

create trigger limit_messages before insert on public.messages
  for each row execute function private.limit_messages();

-- ── memory_items ──────────────────────────────────────────────────────────────────────────
-- At most 500 rows a person, replaced ones counting (a person may mark a memory replaced, so
-- counting only current ones would let them add more).
create function private.limit_memory_items()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('nexus.memory_items:' || new.owner_id::text, 0));
  if (select count(*) from public.memory_items mi where mi.owner_id = new.owner_id) >= 500 then
    raise exception 'memory_limit_reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function private.limit_memory_items() from public;

create trigger limit_memory_items before insert on public.memory_items
  for each row execute function private.limit_memory_items();
