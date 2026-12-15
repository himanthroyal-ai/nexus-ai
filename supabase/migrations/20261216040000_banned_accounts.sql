-- NEXUS AI: a banned account is refused at once (Phase 10, task 9; OWASP ASVS 5.0 V7.4.2;
-- SECURITY §2).
--
-- Banning a user in Supabase Auth (Authentication → Users → Ban, or the admin API's
-- `ban_duration`) stops their refresh token, but the access token they hold stays valid until
-- it expires, up to an hour, and it kept reading and writing their data (measured on the local
-- stack). Auth keeps a ban as `auth.users.banned_until`; Auth's soft delete sets `deleted_at`.
-- So the session check every table runs now also needs the token's user to exist, not be
-- banned and not be deleted. It looks only at the caller's own row, by its primary key.

create or replace function private.session_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
           select 1 from auth.sessions s
           where s.id = nullif((select auth.jwt()) ->> 'session_id', '')::uuid
             and s.user_id = (select auth.uid())
             and (s.not_after is null or s.not_after > now()))
     and exists (
           select 1 from auth.users u
           where u.id = (select auth.uid())
             and (u.banned_until is null or u.banned_until <= now())
             and u.deleted_at is null)
     and (coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
          or not exists (
            select 1 from auth.mfa_factors f
            where f.user_id = (select auth.uid()) and f.status = 'verified'));
$$;
