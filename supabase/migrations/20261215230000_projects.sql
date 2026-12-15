-- Projects in the sidebar (Phase 9): named groups of chats. The table, its policies and the
-- chats' link to it date from Phase 1. Deleting a project keeps its chats: the foreign key sets
-- their project to none, so they go back to Personal.

-- Up to 50 projects per person, as for knowledge bases. Two inserts at once take turns, so they
-- can't both pass at 49. Invoker: the count is of the caller's own rows, which is all they see.
create function private.limit_projects()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('nexus.projects:' || new.owner_id::text, 0));
  if (select count(*) from public.projects p where p.owner_id = new.owner_id) >= 50 then
    raise exception 'project_limit_reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function private.limit_projects() from public;

create trigger limit_projects before insert on public.projects
  for each row execute function private.limit_projects();
