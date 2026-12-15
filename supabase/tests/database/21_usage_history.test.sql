-- The Usage page (Phase 9): my_usage gives the caller's own last days, one per UTC day with
-- zeros where nothing was used, and the daily limits. Each limit it reports is checked against
-- the function that enforces it, so the page can't promise more or less than is allowed.
--   M = 23232323-…, N = 24242424-…
begin;
\ir _helpers.psql

select plan(19);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('23232323-2323-4323-8323-232323232323', 'm@example.test');
select tests.create_user('24242424-2424-4424-8424-242424242424', 'n@example.test');
select public.complete_onboarding('23232323-2323-4323-8323-232323232323', '2026-12-01');

insert into public.user_daily_usage
  (user_id, day, messages, tokens, web_searches, speech_seconds, images_uploaded)
values
  ('23232323-2323-4323-8323-232323232323', (now() at time zone 'utc')::date, 7, 12345, 2, 95, 3),
  ('23232323-2323-4323-8323-232323232323', (now() at time zone 'utc')::date - 2, 1, 400, 0, 0, 0),
  ('23232323-2323-4323-8323-232323232323', (now() at time zone 'utc')::date - 40, 9, 9, 9, 9, 9),
  ('24242424-2424-4424-8424-242424242424', (now() at time zone 'utc')::date, 30, 99999, 15, 900, 40);

create function tests.limit_of(p_name text) returns integer language sql as $$
  select (public.my_usage(1) -> 'limits' ->> p_name)::integer;
$$;
grant execute on function tests.limit_of(text) to authenticated;

-- ── the caller's days ─────────────────────────────────────────────────────────────────────
select tests.act_as('23232323-2323-4323-8323-232323232323');
select is(jsonb_array_length(public.my_usage() -> 'days'), 30, '30 days by default');
select is(public.my_usage() ->> 'today', ((now() at time zone 'utc')::date)::text,
  'today is the UTC day');
select is(public.my_usage() -> 'days' -> 29,
  jsonb_build_object('day', (now() at time zone 'utc')::date, 'messages', 7, 'tokens', 12345,
                     'web_searches', 2, 'speech_seconds', 95, 'pictures', 3),
  'the last day is today, with everything counted');
select is(public.my_usage() -> 'days' -> 27 -> 'tokens', '400'::jsonb,
  'the day before yesterday, in its place');
select is(public.my_usage() -> 'days' -> 28,
  jsonb_build_object('day', (now() at time zone 'utc')::date - 1, 'messages', 0, 'tokens', 0,
                     'web_searches', 0, 'speech_seconds', 0, 'pictures', 0),
  'a day without use is there, with zeros');
select is(
  (select sum((d ->> 'messages')::int) from jsonb_array_elements(public.my_usage() -> 'days') d),
  8::bigint, 'nothing from before the 30 days, and nothing of N''s');
select is(
  array[jsonb_array_length(public.my_usage(0) -> 'days'),
        jsonb_array_length(public.my_usage(500) -> 'days'),
        jsonb_array_length(public.my_usage(null) -> 'days')],
  array[1, 90, 30], 'the number of days is kept to 1–90');

-- The function picks the caller's rows itself, not only through the policies: run by a role
-- that skips them (the owner here), it still gives one person's use.
select tests.act_as_owner();
select set_config('request.jwt.claims', '{"sub":"23232323-2323-4323-8323-232323232323"}', true);
select is(
  array[(select sum((d ->> 'messages')::int)::int
           from jsonb_array_elements(public.my_usage() -> 'days') d),
        jsonb_array_length(public.my_usage() -> 'days')],
  array[8, 30], 'past the policies, only the caller''s use, one row a day');
select tests.act_as('23232323-2323-4323-8323-232323232323');

-- ── limits ────────────────────────────────────────────────────────────────────────────────
select is(public.my_usage() -> 'limits',
  '{"messages": 40, "messages_full": 40, "web_searches": 15, "speech_seconds": 900, "pictures": 40}'::jsonb,
  'the limits, as usual');
select is(public.my_usage(30, 0.1) -> 'limits' -> 'messages', '10'::jsonb,
  'today''s message cap is lower while the free models run low');

-- Each limit is the one its function enforces: one more is allowed, then none.
select tests.act_as_owner();
update public.user_daily_usage
  set speech_seconds = 900 - 10, web_searches = 15 - 1, images_uploaded = 40 - 1
  where user_id = '23232323-2323-4323-8323-232323232323' and day = (now() at time zone 'utc')::date;
select tests.act_as('23232323-2323-4323-8323-232323232323');
select is(array[tests.limit_of('speech_seconds'), tests.limit_of('web_searches'),
                tests.limit_of('pictures')], array[900, 15, 40], '(the limits checked below)');

select tests.act_as_service();
select lives_ok(
  $$ select public.claim_speech('23232323-2323-4323-8323-232323232323', 10) $$,
  'speech: the last 10 seconds are allowed');
select throws_ok(
  $$ select public.claim_speech('23232323-2323-4323-8323-232323232323', 10) $$,
  'P0001', 'speech_daily_limit_reached', 'speech: then no more');
select lives_ok(
  $$ select public.claim_web_search('23232323-2323-4323-8323-232323232323') $$,
  'web searches: the last one is allowed');
select throws_ok(
  $$ select public.claim_web_search('23232323-2323-4323-8323-232323232323') $$,
  'P0001', 'web_search_limit_reached', 'web searches: then no more');
select lives_ok(
  $$ select public.create_attachment('23232323-2323-4323-8323-232323232323', 'image/png', 100) $$,
  'pictures: the last one is allowed');
select throws_ok(
  $$ select public.create_attachment('23232323-2323-4323-8323-232323232323', 'image/png', 100) $$,
  'P0001', 'image_daily_limit_reached', 'pictures: then no more');

select ok(not has_function_privilege('anon', 'public.my_usage(integer, real)', 'execute'),
  'visitors who aren''t signed in can''t ask');
select ok(not has_function_privilege('service_role', 'public.my_usage(integer, real)', 'execute'),
  'nor can the server''s secret key, which has no one to ask for');

select * from finish();
rollback;
