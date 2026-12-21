-- What NEXUS adds inside Supabase's own schemas, written out as SQL for the nightly backup
-- (.github/workflows/backup.yml in himanthroyal-ai/nexus-ai-backups, docs/RUNBOOK.md §5).
--
-- `supabase db dump` leaves the auth and storage schemas out, because a new project brings its
-- own. That also leaves out what our migrations put there: the trigger on auth.users that gives
-- each new account its profile, and the policies on storage.objects that keep files private.
-- This query reads them from the live catalog, so the backup follows the migrations, and prints
-- statements a restore can run after the data. They replace what is there, so running them twice
-- is harmless. A new project has no triggers of its own on auth tables and no storage policies.
select coalesce(string_agg(statement, e'\n' order by kind, name), '-- (nothing)')
from (
  select
    1 as kind,
    t.tgname::text as name,
    regexp_replace(pg_get_triggerdef(t.oid), '^CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER') || ';'
      as statement
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'auth' and not t.tgisinternal
  union all
  select
    2,
    p.tablename || '.' || p.policyname,
    format('drop policy if exists %I on %I.%I;', p.policyname, p.schemaname, p.tablename)
      || e'\n'
      || format(
        'create policy %I on %I.%I as %s for %s to %s%s%s;',
        p.policyname,
        p.schemaname,
        p.tablename,
        p.permissive,
        p.cmd,
        (select string_agg(quote_ident(r), ', ') from unnest(p.roles) as r),
        coalesce(' using (' || p.qual || ')', ''),
        coalesce(' with check (' || p.with_check || ')', '')
      )
  from pg_policies p
  where p.schemaname = 'storage'
) as objects;
