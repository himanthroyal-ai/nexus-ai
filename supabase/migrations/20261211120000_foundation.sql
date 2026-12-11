-- NEXUS AI: foundation (DATABASE_DESIGN §1).
-- Extensions, the private schema for internal functions, shared helpers and privilege defaults.

create extension if not exists vector with schema extensions;   -- halfvec embeddings
create extension if not exists pg_trgm with schema extensions;  -- title search

-- Internal functions live outside the API-exposed schemas, so PostgREST never publishes them.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- Least privilege by default for everything later migrations create in `public`:
-- * anonymous visitors get nothing (the app has no public data);
-- * signed-in users never get TRUNCATE, REFERENCES or TRIGGER (RLS doesn't cover those);
-- * functions are not executable by PUBLIC/anon; each one grants its callers explicitly.
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon;
alter default privileges for role postgres in schema private revoke execute on functions from public;

-- Keeps updated_at current on every table that has one.
create function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function private.set_updated_at() from public;

-- Full-text search language by name (Postgres 17's built-in configurations). Columns store the
-- name as text, because reg* column types can block Postgres major-version upgrades. Returns null
-- for an unknown name, so a check constraint can reject it.
create function private.text_search_config(p_name text)
returns regconfig
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case p_name
    when 'arabic' then 'pg_catalog.arabic'::regconfig
    when 'armenian' then 'pg_catalog.armenian'::regconfig
    when 'basque' then 'pg_catalog.basque'::regconfig
    when 'catalan' then 'pg_catalog.catalan'::regconfig
    when 'danish' then 'pg_catalog.danish'::regconfig
    when 'dutch' then 'pg_catalog.dutch'::regconfig
    when 'english' then 'pg_catalog.english'::regconfig
    when 'finnish' then 'pg_catalog.finnish'::regconfig
    when 'french' then 'pg_catalog.french'::regconfig
    when 'german' then 'pg_catalog.german'::regconfig
    when 'greek' then 'pg_catalog.greek'::regconfig
    when 'hindi' then 'pg_catalog.hindi'::regconfig
    when 'hungarian' then 'pg_catalog.hungarian'::regconfig
    when 'indonesian' then 'pg_catalog.indonesian'::regconfig
    when 'irish' then 'pg_catalog.irish'::regconfig
    when 'italian' then 'pg_catalog.italian'::regconfig
    when 'lithuanian' then 'pg_catalog.lithuanian'::regconfig
    when 'nepali' then 'pg_catalog.nepali'::regconfig
    when 'norwegian' then 'pg_catalog.norwegian'::regconfig
    when 'portuguese' then 'pg_catalog.portuguese'::regconfig
    when 'romanian' then 'pg_catalog.romanian'::regconfig
    when 'russian' then 'pg_catalog.russian'::regconfig
    when 'serbian' then 'pg_catalog.serbian'::regconfig
    when 'simple' then 'pg_catalog.simple'::regconfig
    when 'spanish' then 'pg_catalog.spanish'::regconfig
    when 'swedish' then 'pg_catalog.swedish'::regconfig
    when 'tamil' then 'pg_catalog.tamil'::regconfig
    when 'turkish' then 'pg_catalog.turkish'::regconfig
    when 'yiddish' then 'pg_catalog.yiddish'::regconfig
  end;
$$;
revoke execute on function private.text_search_config(text) from public;
grant execute on function private.text_search_config(text) to authenticated, service_role;

-- Admin = `app_metadata.role = 'admin'` in the verified JWT; only the secret key can set it.
create function private.is_admin()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role' = 'admin', false);
$$;
revoke execute on function private.is_admin() from public;
grant execute on function private.is_admin() to authenticated, service_role;
