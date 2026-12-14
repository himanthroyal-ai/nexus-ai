-- Free quota and fair share (Phase 4): the daily cap shrinks when the shared allowance runs
-- low; title and summary calls are recorded; usage is rolled up daily and kept 30 days.
--   F = 66666666-…; conversation cf…
begin;
\ir _helpers.psql

select plan(19);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('66666666-6666-4666-8666-666666666666', 'f@example.test');
select tests.act_as_service();
select public.complete_onboarding('66666666-6666-4666-8666-666666666666', '2026-12-01');

select tests.act_as('66666666-6666-4666-8666-666666666666');
insert into public.conversations (id) values ('cf000000-0000-4000-8000-000000000001');

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  bool_and(has_function_privilege('authenticated', f, 'execute'))
  and not bool_or(has_function_privilege('anon', f, 'execute')),
  'signed-in users, and only they, begin turns with the share of the allowance left')
from unnest(array['public.begin_turn(uuid, uuid, text, real, extensions.halfvec, text, uuid[])',
                  'public.begin_regenerate(uuid, uuid, real)']) as f;
select ok(
  not bool_or(has_function_privilege(r, f, 'execute')),
  'only the server may call record_usage and rollup_usage')
from unnest(array['anon', 'authenticated']) as r,
     unnest(array['public.record_usage(uuid, text, jsonb)', 'public.rollup_usage()']) as f;
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname, p.proname) in (('public', 'begin_turn'), ('public', 'begin_regenerate'),
                                    ('private', 'open_turn'))),
  3, 'each turn function exists once: the versions without the allowance are gone');

-- ── the fair-share cap ────────────────────────────────────────────────────────────────────
select results_eq(
  $$ select private.fair_share_cap(x)
     from unnest(array[null, 1, 0.5, 0.3, 0.25, 0.1, 0, -1, 'NaN', 'Infinity']::real[]) as x $$,
  $$ values (40), (40), (40), (24), (20), (10), (10), (10), (40), (40) $$,
  'the full cap down to half the allowance; below, it shrinks with it, to no less than 10');

select tests.act_as_owner();
insert into public.user_daily_usage (user_id, day, messages)
values ('66666666-6666-4666-8666-666666666666', (now() at time zone 'utc')::date, 20);
select tests.act_as('66666666-6666-4666-8666-666666666666');

select lives_ok(
  $$ insert into tests.turns values ('f1',
       public.begin_turn('cf000000-0000-4000-8000-000000000001', null, 'Plenty left', 1)) $$,
  'with the whole allowance left, the 21st message of the day goes through');
select throws_ok(
  $$ select public.begin_turn('cf000000-0000-4000-8000-000000000001', null, 'Running low', 0.25) $$,
  'P0001', 'fair_share_limit_reached',
  'with a quarter of the allowance left the cap is 20, so the 21st message waits');
select throws_ok(
  format($$ select public.begin_regenerate('cf000000-0000-4000-8000-000000000001', %L, 0.25) $$,
         tests.turn_id('f1', 'assistant_message_id')),
  'P0001', 'fair_share_limit_reached', 'and so does regenerating');
select lives_ok(
  $$ insert into tests.turns values ('f2',
       public.begin_turn('cf000000-0000-4000-8000-000000000001', null, 'A little more', 0.3)) $$,
  'with 30% left the cap is 24, so 20 messages are still under it');

select tests.act_as_owner();
update public.user_daily_usage set messages = 40
where user_id = '66666666-6666-4666-8666-666666666666';
select tests.act_as('66666666-6666-4666-8666-666666666666');
select throws_ok(
  $$ select public.begin_turn('cf000000-0000-4000-8000-000000000001', null, 'More', 5) $$,
  'P0001', 'daily_limit_reached', 'no share a caller names lifts the cap above the full 40');

-- ── record_usage: titles and summaries ────────────────────────────────────────────────────
select tests.act_as_service();
select lives_ok(
  format($$ select public.record_usage(%L, %L, %L) $$,
         '66666666-6666-4666-8666-666666666666', repeat('d', 32),
         jsonb_build_array(
           jsonb_build_object('provider', 'groq', 'model', 'groq:openai/gpt-oss-20b',
                              'purpose', 'title', 'input_tokens', 60, 'output_tokens', 6,
                              'latency_ms', 300, 'outcome', 'ok'),
           jsonb_build_object('provider', 'groq', 'model', 'groq:openai/gpt-oss-20b',
                              'purpose', 'summary', 'input_tokens', 0, 'output_tokens', 0,
                              'latency_ms', 90, 'outcome', 'rate_limited'))),
  'the server records what a title and a summary cost');
select results_eq(
  $$ select owner_id, purpose, outcome, input_tokens, output_tokens, latency_ms
     from public.model_usage where trace_id = repeat('d', 32) order by id $$,
  $$ values ('66666666-6666-4666-8666-666666666666'::uuid, 'title'::text, 'ok'::text, 60, 6, 300),
            ('66666666-6666-4666-8666-666666666666', 'summary', 'rate_limited', 0, 0, 90) $$,
  'one model_usage row per call, with its purpose');
select results_eq(
  $$ select messages, tokens from public.user_daily_usage
     where user_id = '66666666-6666-4666-8666-666666666666' $$,
  $$ values (40, 66::bigint) $$,
  'their tokens join the day''s usage, but they are not messages');
select is(
  (select count(*)::int from public.model_usage where trace_id = repeat('e', 32)),
  0, 'nothing is recorded yet for the next trace');
select public.record_usage(
  '66666666-6666-4666-8666-666666666666', repeat('e', 32),
  (select jsonb_agg(jsonb_build_object('provider', 'groq', 'model', 'groq:openai/gpt-oss-20b',
                                       'purpose', 'title', 'outcome', 'error', 'latency_ms', n))
   from generate_series(1, 12) as n));
select is(
  (select count(*)::int from public.model_usage where trace_id = repeat('e', 32)),
  8, 'at most 8 calls are recorded at once');
select throws_ok(
  $$ select public.record_usage('66666666-6666-4666-8666-666666666666', repeat('f', 32), '{}') $$,
  '22023', 'invalid_calls', 'calls must come as a list');

-- ── rollup_usage ──────────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
insert into public.model_usage (
  owner_id, provider_id, model_id, purpose, input_tokens, output_tokens, latency_ms, outcome,
  created_at
)
select '66666666-6666-4666-8666-666666666666', 'groq', 'groq:rollup-test', 'chat',
       input_tokens, output_tokens, latency_ms, outcome, now() - age
from (values (100, 10, 100, 'ok', interval '0'),
             (100, 10, 200, 'ok', interval '0'),
             (100, 10, 300, 'fallback', interval '0'),
             (0, 0, 5000, 'timeout', interval '0'),
             (50, 5, 400, 'ok', interval '1 day'),
             (70, 7, 700, 'ok', interval '31 days'))
     as calls (input_tokens, output_tokens, latency_ms, outcome, age);

select tests.act_as_service();
select ok(
  (select (j ->> 'rows')::int >= 2 and (j ->> 'purged')::int >= 1
   from (select public.rollup_usage() as j) as run),
  'the server rolls model usage up, and counts the daily rows written and raw rows deleted');
select results_eq(
  $$ select day, requests, errors, input_tokens, output_tokens, p50_latency_ms, p95_latency_ms
     from public.model_usage_daily where model_id = 'groq:rollup-test' order by day $$,
  $$ values ((now() at time zone 'utc')::date - 1, 1, 0, 50::bigint, 5::bigint, 400, 400),
            ((now() at time zone 'utc')::date, 4, 1, 300::bigint, 30::bigint, 200, 300) $$,
  'one row per day: calls, failures, tokens, and the latencies of the calls that answered');
select is(
  (select count(*)::int from public.model_usage where model_id = 'groq:rollup-test'),
  5, 'raw rows older than 30 days are deleted, the rest kept');

select tests.act_as_owner();
insert into public.model_usage (
  provider_id, model_id, purpose, input_tokens, output_tokens, latency_ms, outcome
)
values ('groq', 'groq:rollup-test', 'chat', 1, 1, 250, 'ok');
select tests.act_as_service();
select public.rollup_usage();
select results_eq(
  $$ select requests, input_tokens from public.model_usage_daily
     where model_id = 'groq:rollup-test' and day = (now() at time zone 'utc')::date $$,
  $$ values (5, 301::bigint) $$,
  'the next run catches up with rows added since, without counting any twice');

select * from finish();
rollback;
