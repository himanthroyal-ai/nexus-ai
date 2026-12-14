-- Voice (Phase 8): each person's daily allowance of speech-to-text, 900 seconds of audio,
-- claimed before a recording is transcribed, as Groq counts it (at least 10 seconds each), and
-- given back when no provider could transcribe it.
--   S = 17171717-…, T = 27272727-…, N = 37373737-… (not onboarded),
--   H = 47474747-… (age confirmed, terms never accepted)
begin;
\ir _helpers.psql

select plan(20);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('17171717-1717-4717-8717-171717171717', 's@example.test');
select tests.create_user('27272727-2727-4727-8727-272727272727', 't@example.test');
select tests.create_user('37373737-3737-4737-8737-373737373737', 'n@example.test');
select tests.create_user('47474747-4747-4747-8747-474747474747', 'h@example.test');
select tests.act_as_service();
select public.complete_onboarding('17171717-1717-4717-8717-171717171717', '2026-12-01');
select public.complete_onboarding('27272727-2727-4727-8727-272727272727', '2026-12-01');
select tests.act_as_owner();
update public.profiles set age_confirmed_at = now()
where id = '47474747-4747-4747-8747-474747474747';

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
select ok(
  not bool_or(has_function_privilege(r, f, 'execute')),
  'only the server may claim or give back speech seconds')
from unnest(array['anon', 'authenticated']) as r,
     unnest(array['public.claim_speech(uuid, integer)',
                  'public.release_speech(uuid, date, integer)']) as f;
select ok(
  bool_and(has_function_privilege('service_role', f, 'execute')),
  'and the server may')
from unnest(array['public.claim_speech(uuid, integer)',
                  'public.release_speech(uuid, date, integer)']) as f;

-- ── claiming ──────────────────────────────────────────────────────────────────────────────
select tests.act_as_service();
select is(public.claim_speech('17171717-1717-4717-8717-171717171717', 42)->>'seconds_left',
  '858', 'a 42-second recording leaves 858 seconds today');
select is(public.claim_speech('17171717-1717-4717-8717-171717171717', 3)->>'seconds_left',
  '848', 'one of 3 seconds counts as 10, as Groq bills it');
select is(public.claim_speech('17171717-1717-4717-8717-171717171717', 1)->>'day',
  ((now() at time zone 'utc')::date)::text, 'a claim names the UTC day it counted against');
select is(
  (select speech_seconds from public.user_daily_usage
   where user_id = '17171717-1717-4717-8717-171717171717'
     and day = (now() at time zone 'utc')::date),
  62, 'each claim is counted once');
select is(
  (select messages + web_searches + images_uploaded from public.user_daily_usage
   where user_id = '17171717-1717-4717-8717-171717171717'),
  0, 'speech is counted apart from messages, searches and pictures');

select tests.act_as_owner();
update public.user_daily_usage set speech_seconds = 860
where user_id = '17171717-1717-4717-8717-171717171717';
select tests.act_as_service();
select is(public.claim_speech('17171717-1717-4717-8717-171717171717', 40)->>'seconds_left',
  '0', 'the last 40 seconds can be used');
select throws_ok(
  $$ select public.claim_speech('17171717-1717-4717-8717-171717171717', 1) $$,
  'P0001', 'speech_daily_limit_reached', 'and after them nothing more');
select is(
  (select speech_seconds from public.user_daily_usage
   where user_id = '17171717-1717-4717-8717-171717171717'),
  900, 'a refused claim isn''t counted');
select is(public.claim_speech('27272727-2727-4727-8727-272727272727', 120)->>'seconds_left',
  '780', 'each person has their own allowance');

-- ── what is refused ───────────────────────────────────────────────────────────────────────
select throws_ok(
  $$ select public.claim_speech('37373737-3737-4737-8737-373737373737', 5) $$,
  'P0001', 'onboarding_required', 'speech waits until a person has finished signing up');
select throws_ok(
  $$ select public.claim_speech('47474747-4747-4747-8747-474747474747', 5) $$,
  'P0001', 'onboarding_required', 'confirming one''s age without accepting the terms isn''t enough');
select throws_ok(
  $$ select public.claim_speech('27272727-2727-4727-8727-272727272727', 0) $$,
  '22023', 'invalid_speech', 'a recording of no seconds is refused');
select throws_ok(
  $$ select public.claim_speech('27272727-2727-4727-8727-272727272727', 121) $$,
  '22023', 'invalid_speech', 'a recording of more than 2 minutes is refused');
select throws_ok(
  $$ select public.claim_speech('27272727-2727-4727-8727-272727272727', null) $$,
  '22023', 'invalid_speech', 'a recording of unknown length is refused');
select is(
  (select speech_seconds from public.user_daily_usage
   where user_id = '27272727-2727-4727-8727-272727272727'),
  120, 'refused recordings aren''t counted');

-- ── giving back ───────────────────────────────────────────────────────────────────────────
select public.release_speech('27272727-2727-4727-8727-272727272727',
  (now() at time zone 'utc')::date, 120);
select is(
  (select speech_seconds from public.user_daily_usage
   where user_id = '27272727-2727-4727-8727-272727272727'),
  0, 'a recording no provider could transcribe is given back');
select public.release_speech('27272727-2727-4727-8727-272727272727',
  (now() at time zone 'utc')::date, 120);
select is(
  (select speech_seconds from public.user_daily_usage
   where user_id = '27272727-2727-4727-8727-272727272727'),
  0, 'never below nothing');
select public.release_speech('17171717-1717-4717-8717-171717171717',
  (now() at time zone 'utc')::date - 1, 120);
select is(
  (select speech_seconds from public.user_daily_usage
   where user_id = '17171717-1717-4717-8717-171717171717'),
  900, 'a claim from yesterday gives nothing back to today');

select * from finish();
rollback;
