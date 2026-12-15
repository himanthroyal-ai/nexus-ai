-- Signed-out devices and two-factor sign-in (Phase 9, task 3): every table lets a token through
-- only while its session exists, belongs to its user and hasn't run out, and, for an account
-- with a verified authenticator app, only after the second factor (aal2). The device list
-- shows only the caller's own sessions. Auth's hook says in each token whether a second factor
-- is set up, and nobody else can run it. A banned or deleted account sees nothing (Phase 10).
--   K = 20202020-…, L = 21212121-…
begin;
\ir _helpers.psql

select plan(34);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('20202020-2020-4020-8020-202020202020', 'k@example.test');
select tests.create_user('21212121-2121-4121-8121-212121212121', 'l@example.test');

insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, user_agent, aal) values
  ('a0000000-0000-4000-8000-000000000001', '20202020-2020-4020-8020-202020202020',
   now() - interval '2 days', now() - interval '2 days', (now() - interval '1 hour') at time zone 'utc',
   'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0', 'aal1'),
  ('a0000000-0000-4000-8000-000000000002', '20202020-2020-4020-8020-202020202020',
   now() - interval '5 days', now() - interval '5 days', (now() - interval '3 days') at time zone 'utc',
   'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', 'aal1'),
  ('a0000000-0000-4000-8000-000000000003', '21212121-2121-4121-8121-212121212121',
   now(), now(), null, 'L''s browser', 'aal1');
insert into auth.sessions (id, user_id, created_at, updated_at, not_after, aal) values
  ('a0000000-0000-4000-8000-000000000004', '20202020-2020-4020-8020-202020202020',
   now() - interval '9 days', now() - interval '9 days', now() - interval '1 minute', 'aal1');

-- A token for user `p_user`, naming session `p_session`, at assurance level `p_aal`.
create function tests.token(p_user uuid, p_session uuid, p_aal text default 'aal1')
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', p_user, 'role', 'authenticated', 'session_id', p_session, 'aal', p_aal))::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
grant execute on function tests.token(uuid, uuid, text) to authenticated, service_role;

create function tests.sees_profile() returns integer language sql as $$
  select count(*)::int from public.profiles;
$$;
grant execute on function tests.sees_profile() to authenticated;

-- ── the rule is on every table, and on the file store ─────────────────────────────────────
select is_empty(
  $$ select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and not exists (
         select 1 from pg_policies p
         where p.schemaname = 'public' and p.tablename = c.relname
           and p.policyname = 'signed-in session only' and p.permissive = 'RESTRICTIVE'
           and p.cmd = 'ALL' and p.roles = '{authenticated}') $$,
  'every public table has the restrictive session rule (a new table must add it)');
select ok(exists (
  select 1 from pg_policies p
  where p.schemaname = 'storage' and p.tablename = 'objects'
    and p.policyname = 'nexus: signed-in session only' and p.permissive = 'RESTRICTIVE'
    and p.cmd = 'ALL'), 'the file store has it too');

-- ── sessions ──────────────────────────────────────────────────────────────────────────────
select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000001');
select is(tests.sees_profile(), 1, 'a signed-in session sees its own profile');
select is(public.session_ok(), true, 'session_ok agrees');

select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000004');
select is(tests.sees_profile(), 0, 'a session past its time limit sees nothing');

select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000003');
select is(tests.sees_profile(), 0, 'a token naming another user''s session sees nothing');

select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-0000000000ff');
select is(tests.sees_profile(), 0, 'a token naming an unknown session sees nothing');

select tests.token('20202020-2020-4020-8020-202020202020', null);
select is(tests.sees_profile(), 0, 'a token naming no session sees nothing');

-- Signing out another device deletes its session, as Supabase Auth does.
select tests.act_as_owner();
delete from auth.sessions where id = 'a0000000-0000-4000-8000-000000000002';
select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000002');
select is(tests.sees_profile(), 0, 'a signed-out device sees nothing, though its token is valid');
select is(public.session_ok(), false, 'and session_ok says so');
select throws_ok(
  $$ insert into public.projects (name) values ('From a signed-out device') $$,
  '42501', null, 'and can write nothing');
select is(public.my_sessions(), '[]'::jsonb, 'and lists no devices');

-- ── two-factor sign-in ────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values ('f0000000-0000-4000-8000-000000000001', '20202020-2020-4020-8020-202020202020',
        'Authenticator app', 'totp', 'unverified', now(), now());
select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000001');
select is(tests.sees_profile(), 1, 'a factor still being set up asks for nothing yet');

select tests.act_as_owner();
update auth.mfa_factors set status = 'verified' where id = 'f0000000-0000-4000-8000-000000000001';
select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000001');
select is(tests.sees_profile(), 0, 'with a verified factor, a first-step (aal1) token sees nothing');
select throws_ok(
  $$ insert into public.projects (name) values ('Before the code') $$,
  '42501', null, 'and can write nothing');
select is(public.session_ok(), false, 'and session_ok says so');

select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000001', null);
select is(tests.sees_profile(), 0, 'nor does a token naming no assurance level');

select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000001', 'aal2');
select is(tests.sees_profile(), 1, 'after the code (aal2) it sees its profile again');
select lives_ok(
  $$ insert into public.projects (name) values ('After the code') $$,
  'and can write (so the refused writes above are the session rule''s doing)');

select tests.token('21212121-2121-4121-8121-212121212121', 'a0000000-0000-4000-8000-000000000003');
select is(tests.sees_profile(), 1, 'another user''s factor asks nothing of L');

-- ── the device list ───────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values
  ('a0000000-0000-4000-8000-000000000005', '20202020-2020-4020-8020-202020202020',
   now() - interval '1 day', now() - interval '10 minutes', 'aal1');
select tests.token('20202020-2020-4020-8020-202020202020', 'a0000000-0000-4000-8000-000000000001', 'aal2');
select is(
  (select jsonb_agg(s -> 'id' order by n) from jsonb_array_elements(public.my_sessions())
     with ordinality as x (s, n)),
  '["a0000000-0000-4000-8000-000000000001", "a0000000-0000-4000-8000-000000000005"]'::jsonb,
  'K''s devices: this one first, then the most recent; not L''s, nor one that ran out');
select is(
  (select jsonb_agg(s -> 'current' order by n) from jsonb_array_elements(public.my_sessions())
     with ordinality as x (s, n)),
  '[true, false]'::jsonb, 'this device is marked');
select is(
  (select array_agg(k order by k) from jsonb_object_keys(public.my_sessions() -> 0) as k),
  array['created_at', 'current', 'id', 'last_active_at', 'user_agent'],
  'a device is described without its address');
select is(public.my_sessions() -> 0 ->> 'user_agent',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0', 'with its browser');

-- ── a banned account (Phase 10) ───────────────────────────────────────────────────────────
-- Banning stops the refresh token; the access token held must stop working too.
select tests.act_as_owner();
update auth.users set banned_until = now() + interval '1 day' where id = '21212121-2121-4121-8121-212121212121';
select tests.token('21212121-2121-4121-8121-212121212121', 'a0000000-0000-4000-8000-000000000003');
select is(tests.sees_profile(), 0, 'a banned account sees nothing, though its session exists');
select is(public.session_ok(), false, 'and session_ok says so');
select throws_ok(
  $$ insert into public.projects (name) values ('While banned') $$,
  '42501', null, 'and can write nothing');

select tests.act_as_owner();
update auth.users set banned_until = now() - interval '1 minute' where id = '21212121-2121-4121-8121-212121212121';
select tests.token('21212121-2121-4121-8121-212121212121', 'a0000000-0000-4000-8000-000000000003');
select is(tests.sees_profile(), 1, 'once the ban has run out, it sees its profile again');

select tests.act_as_owner();
update auth.users set banned_until = null, deleted_at = now() where id = '21212121-2121-4121-8121-212121212121';
select tests.token('21212121-2121-4121-8121-212121212121', 'a0000000-0000-4000-8000-000000000003');
select is(tests.sees_profile(), 0, 'an account Auth has deleted (soft delete) sees nothing');
select tests.act_as_owner();
update auth.users set deleted_at = null where id = '21212121-2121-4121-8121-212121212121';

-- ── Auth's hook ───────────────────────────────────────────────────────────────────────────
-- Run as the owner here (tests can't become supabase_auth_admin); Auth's right to run it is
-- checked below.
select tests.act_as_owner();
select is(
  public.custom_access_token_hook(jsonb_build_object(
    'user_id', '20202020-2020-4020-8020-202020202020',
    'claims', jsonb_build_object('sub', '20202020-2020-4020-8020-202020202020', 'aal', 'aal1'),
    'authentication_method', 'oauth')) -> 'claims',
  jsonb_build_object('sub', '20202020-2020-4020-8020-202020202020', 'aal', 'aal1',
                     'mfa_enrolled', true),
  'the hook adds mfa_enrolled: true for an account with a verified factor, keeping the rest');
select is(
  public.custom_access_token_hook(jsonb_build_object(
    'user_id', '21212121-2121-4121-8121-212121212121',
    'claims', jsonb_build_object('sub', '21212121-2121-4121-8121-212121212121'))) #> '{claims,mfa_enrolled}',
  'false'::jsonb, 'and false for one without');

select is(
  array(select r from unnest(array['anon', 'authenticated', 'service_role']) as r
        where has_function_privilege(r, 'public.custom_access_token_hook(jsonb)', 'execute')),
  '{}'::text[], 'nobody but Auth can run the hook');
select ok(has_function_privilege('supabase_auth_admin', 'public.custom_access_token_hook(jsonb)',
                                 'execute'), 'and Auth can');
select ok(not has_function_privilege('anon', 'private.session_allowed()', 'execute')
          and not has_function_privilege('anon', 'public.my_sessions()', 'execute'),
  'visitors who aren''t signed in can''t ask either');

select * from finish();
rollback;
