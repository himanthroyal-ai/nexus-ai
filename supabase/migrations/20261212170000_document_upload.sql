-- NEXUS AI: uploading documents (Phase 6; DATABASE_DESIGN §6, SECURITY §11).
-- The API deletes a document through the server, which records it and deletes its file too. An
-- hourly job clears uploads abandoned for a day and files no live document owns. Knowledge
-- bases are capped.

-- ── delete_document (system RPC): a person deletes a document ─────────────────────────────
-- Deletes one of the owner's documents, with its passages and its places in knowledge bases,
-- and records it in the audit log (SECURITY §11): its size and passage count, never its name.
-- Returns the path of its file, which the Worker deletes from Storage. Raises
-- document_not_found when it isn't theirs or is gone.
create function public.delete_document(p_owner_id uuid, p_document_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_path text;
  v_chunks integer;
  v_bytes bigint;
begin
  delete from public.documents d
  where d.id = p_document_id and d.owner_id = p_owner_id
  returning d.storage_path, d.chunk_count, d.size_bytes into v_path, v_chunks, v_bytes;
  if not found then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (p_owner_id, 'document.delete', 'document', p_document_id::text,
          jsonb_build_object('chunks', v_chunks, 'bytes', v_bytes));
  return v_path;
end;
$$;
revoke execute on function public.delete_document(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_document(uuid, uuid) to service_role;

-- ── document_cleanup (system RPC): the hourly job ─────────────────────────────────────────
-- - Documents left unfinished for a day, with no batch since, are deleted with their passages.
-- - Their files are returned, with every file in the documents bucket older than an hour that
--   no unfinished or ready document owns: a failed document's, one deleted through the Data
--   API, or one whose delete from Storage failed. The hour spares a file that is still being
--   uploaded.
-- Storage objects can only be removed through the Storage API, so the Worker deletes the files.
-- At most p_limit documents and p_limit other files a run. Returns {abandoned, paths}.
create function public.document_cleanup(p_limit integer default 500)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  with abandoned as (
    delete from public.documents d
    where d.id in (
      select a.id from public.documents a
      where a.status in ('uploaded', 'parsing', 'embedding')
        and a.updated_at < now() - interval '1 day'
      order by a.updated_at
      limit p_limit
    )
    returning d.storage_path
  ),
  -- Read before the deletes above, which add their own files.
  orphans as (
    select o.name
    from storage.objects o
    where o.bucket_id = 'documents'
      and o.created_at < now() - interval '1 hour'
      and not exists (
        select 1 from public.documents d
        where d.storage_path = o.name and d.status <> 'failed'
      )
    order by o.created_at
    limit p_limit
  )
  select jsonb_build_object(
    'abandoned', (select count(*) from abandoned),
    'paths', coalesce(
      (select jsonb_agg(f.path order by f.path)
       from (select a.storage_path as path from abandoned a where a.storage_path is not null
             union
             select o.name from orphans o) f),
      '[]'::jsonb));
$$;
revoke execute on function public.document_cleanup(integer) from public, anon, authenticated;
grant execute on function public.document_cleanup(integer) to service_role;

-- ── knowledge bases: at most 50 per person ────────────────────────────────────────────────
-- Users create them through the Data API, so the database keeps the count. It runs as the
-- user, who sees only their own.
create function private.limit_knowledge_bases()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(
    hashtextextended('nexus.knowledge_bases:' || new.owner_id::text, 0));
  if (select count(*) from public.knowledge_bases kb where kb.owner_id = new.owner_id) >= 50 then
    raise exception 'knowledge_base_limit_reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function private.limit_knowledge_bases() from public;

create trigger limit_knowledge_bases before insert on public.knowledge_bases
  for each row execute function private.limit_knowledge_bases();
