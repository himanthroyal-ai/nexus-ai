-- The web tools in a turn (Phase 8): each person's daily share of web searches, claimed as each
-- search starts, and counted apart from their messages.
--   W = 77777777-…, V = 78787878-…
begin;
\ir _helpers.psql

select plan(17);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('77777777-7777-4777-8777-777777777777', 'w@example.test');
select tests.create_user('78787878-7878-4878-8878-787878787878', 'v@example.test');

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  not bool_or(has_function_privilege(r, 'public.claim_web_search(uuid, real)', 'execute')),
  'only the server may claim a web search')
from unnest(array['anon', 'authenticated']) as r;
-- The daily cap itself is a plain number the Usage page shows (Phase 9): signed-in users may
-- read it, visitors may not. The share, which depends on what is left of the month, stays the
-- server's.
select ok(
  not bool_or(has_function_privilege(r, 'private.web_search_share(real)', 'execute'))
    and not has_function_privilege('anon', 'private.daily_web_search_cap()', 'execute')
    and has_function_privilege('authenticated', 'private.daily_web_search_cap()', 'execute'),
  'and only it reads the share; signed-in users read the cap')
from unnest(array['anon', 'authenticated']) as r;

-- ── the share ─────────────────────────────────────────────────────────────────────────────
select results_eq(
  $$ select private.web_search_share(x)
     from unnest(array[null, 1, 0.5, 0.3, 0.25, 0.1, 0, -1, 'NaN', 'Infinity']::real[]) as x $$,
  $$ values (15), (15), (15), (9), (8), (3), (3), (3), (15), (15) $$,
  'the full share while the allowance keeps up with the month; below half, it shrinks with it, '
  || 'to no fewer than 3');

-- ── claiming searches ─────────────────────────────────────────────────────────────────────
select tests.act_as_service();
select is(public.claim_web_search('77777777-7777-4777-8777-777777777777'), 14,
  'the first search of the day leaves 14');
select is(public.claim_web_search('77777777-7777-4777-8777-777777777777', 1), 13,
  'and the next, 13');
select is(
  (select web_searches from public.user_daily_usage
   where user_id = '77777777-7777-4777-8777-777777777777'
     and day = (now() at time zone 'utc')::date),
  2, 'each search is counted once');

select tests.act_as_owner();
update public.user_daily_usage set web_searches = 14
where user_id = '77777777-7777-4777-8777-777777777777';
select tests.act_as_service();
select is(public.claim_web_search('77777777-7777-4777-8777-777777777777'), 0,
  'the 15th search leaves none');
select throws_ok(
  $$ select public.claim_web_search('77777777-7777-4777-8777-777777777777') $$,
  'P0001', 'web_search_limit_reached', 'the 16th is refused');
select is(
  (select web_searches from public.user_daily_usage
   where user_id = '77777777-7777-4777-8777-777777777777'),
  15, 'and isn''t counted');
select is(
  (select messages from public.user_daily_usage
   where user_id = '77777777-7777-4777-8777-777777777777'),
  0, 'searches are counted apart from messages');

-- With the month's allowance running out, the share is 3.
select is(public.claim_web_search('78787878-7878-4878-8878-787878787878', 0.1), 2,
  'with little of the allowance left, a share of 3');
select lives_ok(
  $$ select public.claim_web_search('78787878-7878-4878-8878-787878787878', 0.1),
            public.claim_web_search('78787878-7878-4878-8878-787878787878', 0.1) $$,
  'takes three searches');
select throws_ok(
  $$ select public.claim_web_search('78787878-7878-4878-8878-787878787878', 0.1) $$,
  'P0001', 'web_search_limit_reached', 'and refuses a fourth');
select is(public.claim_web_search('78787878-7878-4878-8878-787878787878'), 11,
  'once the allowance recovers, the full share applies again');

-- Yesterday's searches don't count today.
select tests.act_as_owner();
update public.user_daily_usage set day = day - 1
where user_id = '78787878-7878-4878-8878-787878787878';
select tests.act_as_service();
select is(public.claim_web_search('78787878-7878-4878-8878-787878787878'), 14,
  'each UTC day starts a new share');

-- ── reading the count ─────────────────────────────────────────────────────────────────────
select tests.act_as('77777777-7777-4777-8777-777777777777');
select results_eq(
  $$ select web_searches from public.user_daily_usage $$,
  $$ values (15) $$,
  'a user sees their own searches today, and nobody else''s');
select throws_ok(
  $$ update public.user_daily_usage set web_searches = 0 $$,
  '42501', null, 'and can''t change them');

select * from finish();
rollback;
