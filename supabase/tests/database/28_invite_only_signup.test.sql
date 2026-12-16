-- Invite-only sign-up (Phase 11, task 1): Auth's before-user-created hook lets an account be
-- created only for an invited address, and nobody but Auth and the secret key can see or change
-- the invite list.
begin;
\ir _helpers.psql

select plan(20);

-- An event as Auth sends it, for a new account with this address.
create function tests.signup_event(p_email text, p_meta jsonb default '{}') returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'metadata', jsonb_build_object('name', 'before-user-created'),
    'user', jsonb_build_object(
      'email', p_email, 'app_metadata', jsonb_build_object('provider', 'github'),
      'user_metadata', p_meta));
$$;
grant execute on function tests.signup_event(text, jsonb) to supabase_auth_admin;

-- ── inviting, with the secret key ─────────────────────────────────────────────────────────
select tests.act_as_service();
select is(public.invite_signup('  Invited@Example.TEST '), 'invited@example.test',
  'an invite is stored lower-case and trimmed');
select is(public.invite_signup('invited@example.test'), 'invited@example.test',
  'inviting the same address twice changes nothing');
select tests.act_as_owner();
select is((select count(*)::int from private.signup_invites
           where email = 'invited@example.test'), 1, 'one row for the address');
select throws_ok($$ insert into private.signup_invites (email) values ('Mixed@Example.test') $$,
  '23514', null, 'the list refuses an address that isn''t lower-case');
select throws_ok($$ insert into private.signup_invites (email) values ('not-an-address') $$,
  '23514', null, 'the list refuses something that isn''t an address');

-- ── the hook ──────────────────────────────────────────────────────────────────────────────
-- Run here as the owner: a test can't become supabase_auth_admin. The end-to-end suite signs
-- up through Auth itself (e2e/invites.spec.ts); its rights are checked at the end.
select is(public.before_user_created_hook(tests.signup_event('invited@example.test')),
  '{}'::jsonb, 'an invited address may create an account');
select is(public.before_user_created_hook(tests.signup_event(' INVITED@example.test ')),
  '{}'::jsonb, 'however the provider spells it');
select is(public.before_user_created_hook(
    tests.signup_event('invited@example.test', '{"email_verified": true}')),
  '{}'::jsonb, 'with the provider saying the address is verified');
select is(public.before_user_created_hook(tests.signup_event('stranger@example.test')),
  '{"error": {"http_code": 403, "message": '
  '"NEXUS AI is invite-only for now. Ask its owner for an invite."}}'::jsonb,
  'an address that wasn''t invited is refused, with 403 and our message');
select is(public.before_user_created_hook(
    tests.signup_event('invited@example.test', '{"email_verified": false}'))
    -> 'error' ->> 'http_code', '403',
  'an invited address the provider hasn''t verified is refused');
select is(public.before_user_created_hook(tests.signup_event(null)) -> 'error' ->> 'http_code',
  '403', 'an account without an address (a phone, an anonymous sign-in) is refused');
select is(public.before_user_created_hook('{}'::jsonb) -> 'error' ->> 'http_code', '403',
  'an event without a user is refused');
select is(public.before_user_created_hook(tests.signup_event('invited@example.test.evil'))
    -> 'error' ->> 'http_code', '403', 'a longer address isn''t a match');

-- ── nobody else ───────────────────────────────────────────────────────────────────────────
select tests.create_user('28282828-0000-4000-8000-000000000028', 'member@example.test');
select tests.act_as('28282828-0000-4000-8000-000000000028');
select throws_ok($$ select public.invite_signup('friend@example.test') $$, '42501', null,
  'a signed-in user can''t invite anyone');
select throws_ok($$ select public.before_user_created_hook('{}'::jsonb) $$, '42501', null,
  'nor run the hook');
select throws_ok($$ select count(*) from private.signup_invites $$, '42501', null,
  'nor read the list');
select tests.act_as_anon();
select throws_ok($$ select public.invite_signup('me@example.test') $$, '42501', null,
  'a visitor can''t invite themselves');
select tests.act_as_service();
select throws_ok($$ select count(*) from private.signup_invites $$, '42501', null,
  'the secret key adds invites only through invite_signup, and can''t list them');

-- ── Auth's rights: run the hook and read the list, nothing more ───────────────────────────
select ok(has_function_privilege('supabase_auth_admin',
    'public.before_user_created_hook(jsonb)', 'execute')
  and has_table_privilege('supabase_auth_admin', 'private.signup_invites', 'select')
  and exists (select 1 from pg_policies where schemaname = 'private'
              and tablename = 'signup_invites' and cmd = 'SELECT'
              and roles = '{supabase_auth_admin}'),
  'Auth may run the hook and read the list');
select ok(not (has_table_privilege('supabase_auth_admin', 'private.signup_invites', 'insert')
            or has_table_privilege('supabase_auth_admin', 'private.signup_invites', 'update')
            or has_table_privilege('supabase_auth_admin', 'private.signup_invites', 'delete')),
  'and may not change it');

select * from finish();
rollback;
