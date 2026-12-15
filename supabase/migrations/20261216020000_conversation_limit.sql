-- Up to 5,000 conversations per person (Phase 10, task 3). Each answer is capped by the day,
-- but a new conversation was not, so a script could fill the shared database (500 MB on the
-- free plan) with empty ones. 5,000 is years of daily use; archived ones count, deleted ones
-- don't. Two inserts at once take turns, so they can't both pass at 4,999. Invoker, as for
-- projects: the count is of the caller's own rows, which is all they see.
create function private.limit_conversations()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('nexus.conversations:' || new.owner_id::text, 0));
  if (select count(*) from public.conversations c where c.owner_id = new.owner_id) >= 5000 then
    raise exception 'conversation_limit_reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function private.limit_conversations() from public;

create trigger limit_conversations before insert on public.conversations
  for each row execute function private.limit_conversations();
