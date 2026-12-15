-- The admin page (Phase 9): only an administrator, signed in with a live session, may switch a
-- model off or on, see every model's calls, or the database's size. Who switched a model is
-- taken from the session, and each switch is in the audit log.
--   A = 25252525-… (an administrator), M = 26262626-… (a member)
begin;
\ir _helpers.psql

select plan(25);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('25252525-2525-4525-8525-252525252525', 'a@example.test');
select tests.create_user('26262626-2626-4626-8626-262626262626', 'm@example.test');

-- Calls of two models: groq's an hour ago (10 answered, 1 after a fallback, 4 failed), one two
-- days ago and one past the 7 days; Workers AI's once.
insert into public.model_usage (provider_id, model_id, purpose, latency_ms, outcome, created_at)
select 'groq', 'groq:test-model', 'chat', n * 100, 'ok', now() - interval '1 hour'
from generate_series(1, 10) as n;
insert into public.model_usage (provider_id, model_id, purpose, latency_ms, outcome, created_at)
values
  ('groq', 'groq:test-model', 'chat', 50, 'fallback', now() - interval '1 hour'),
  ('groq', 'groq:test-model', 'chat', 5000, 'error', now() - interval '1 hour'),
  ('groq', 'groq:test-model', 'chat', 5000, 'error', now() - interval '1 hour'),
  ('groq', 'groq:test-model', 'chat', 90, 'rate_limited', now() - interval '1 hour'),
  ('groq', 'groq:test-model', 'title', 9000, 'timeout', now() - interval '1 hour'),
  ('groq', 'groq:test-model', 'chat', 100, 'ok', now() - interval '2 days'),
  ('groq', 'groq:test-model', 'chat', 1, 'ok', now() - interval '10 days'),
  -- Just past the 30 days a span may cover.
  ('groq', 'groq:test-model', 'chat', 1, 'ok', now() - interval '30 days 12 hours'),
  ('workers-ai', 'workers-ai:test-model', 'embed', 20, 'ok', now() - interval '1 hour');

create function tests.stat(p_days integer, p_model text) returns jsonb language sql as $$
  select s from jsonb_array_elements(public.admin_model_stats(p_days)) s
  where s ->> 'model_id' = p_model;
$$;
grant execute on function tests.stat(integer, text) to authenticated;

create function tests.switch_audits() returns setof jsonb language sql security definer
set search_path = '' as $$
  select jsonb_build_object('actor', a.actor_id, 'target', a.target_id, 'metadata', a.metadata)
  from public.audit_logs a
  where a.action = 'admin.model_switch' and a.actor_id = '25252525-2525-4525-8525-252525252525'
  order by a.id;
$$;

-- Switches other runs left (the end-to-end tests') go, inside this test's transaction only;
-- one is set beforehand, as the secret key would.
delete from public.model_switches;
insert into public.model_switches (model_id, enabled) values ('gemini:test-model', false);

-- ── a member ──────────────────────────────────────────────────────────────────────────────
select tests.act_as('26262626-2626-4626-8626-262626262626');
select is((select array_agg(model_id) from public.model_switches), array['gemini:test-model'],
  'a member may read the switches');
select throws_ok($$ select public.switch_model('groq:test-model', false) $$, '42501', null,
  'a member can''t switch a model off');
select throws_ok(
  $$ insert into public.model_switches (model_id, enabled) values ('groq:test-model', false) $$,
  '42501', null, 'nor write a switch through the Data API');
select throws_ok($$ select public.admin_model_stats(7) $$, '42501', 'admin_only',
  'nor see the models'' calls');
select throws_ok($$ select public.admin_database_size() $$, '42501', 'admin_only',
  'nor the database''s size');

-- A member claiming to be an administrator in a field of the token they control.
select set_config('request.jwt.claims', jsonb_build_object(
  'sub', '26262626-2626-4626-8626-262626262626', 'role', 'authenticated',
  'user_metadata', jsonb_build_object('role', 'admin'),
  'session_id', tests.session_for('26262626-2626-4626-8626-262626262626'),
  'aal', 'aal1')::text, true);
select throws_ok($$ select public.switch_model('groq:test-model', false) $$, '42501', null,
  'user_metadata saying admin counts for nothing: only app_metadata does');

-- ── an administrator ──────────────────────────────────────────────────────────────────────
select tests.act_as('25252525-2525-4525-8525-252525252525', '{"role": "admin"}');
select lives_ok($$ select public.switch_model('groq:test-model', false) $$,
  'an administrator switches a model off');
select is(
  (select jsonb_build_object('enabled', enabled, 'by', changed_by)
   from public.model_switches where model_id = 'groq:test-model'),
  jsonb_build_object('enabled', false, 'by', '25252525-2525-4525-8525-252525252525'),
  'it is off, switched by them');

select lives_ok($$ select public.switch_model('groq:test-model', true) $$,
  'and on again');
select is((select count(*) from public.model_switches), 2::bigint,
  'one row per model, changed in place');
select is((select enabled from public.model_switches where model_id = 'groq:test-model'), true,
  'it is on');

select lives_ok(
  $$ insert into public.model_switches (model_id, enabled, changed_by, changed_at)
     values ('workers-ai:test-model', false, '26262626-2626-4626-8626-262626262626',
             '2020-01-01') $$,
  'a switch written straight to the table');
select is(
  (select jsonb_build_object('by', changed_by, 'recent', changed_at > now() - interval '1 minute')
   from public.model_switches where model_id = 'workers-ai:test-model'),
  jsonb_build_object('by', '25252525-2525-4525-8525-252525252525', 'recent', true),
  'still says who switched it and when, whatever the request said');
select throws_ok(
  $$ update public.model_switches set model_id = 'groq:other' where model_id = 'groq:test-model' $$,
  '42501', null, 'a switch can''t be moved to another model');
select throws_ok($$ select public.switch_model('Not a model', false) $$, '23514', null,
  'only a model id is accepted');

reset role;
select is(array(select tests.switch_audits()), array[
  jsonb_build_object('actor', '25252525-2525-4525-8525-252525252525',
    'target', 'groq:test-model', 'metadata', jsonb_build_object('enabled', false)),
  jsonb_build_object('actor', '25252525-2525-4525-8525-252525252525',
    'target', 'groq:test-model', 'metadata', jsonb_build_object('enabled', true)),
  jsonb_build_object('actor', '25252525-2525-4525-8525-252525252525',
    'target', 'workers-ai:test-model', 'metadata', jsonb_build_object('enabled', false))],
  'every switch is in the audit log, under the administrator');

-- ── the models' calls ─────────────────────────────────────────────────────────────────────
select tests.act_as('25252525-2525-4525-8525-252525252525', '{"role": "admin"}');
select is(tests.stat(7, 'groq:test-model'),
  jsonb_build_object('provider_id', 'groq', 'model_id', 'groq:test-model', 'requests', 16,
    'errors', 4, 'p50_latency_ms', 400, 'p95_latency_ms', 1000),
  '7 days: every purpose counted, failures as errors, latencies of the calls that answered');
select is(tests.stat(1, 'groq:test-model'),
  jsonb_build_object('provider_id', 'groq', 'model_id', 'groq:test-model', 'requests', 15,
    'errors', 4, 'p50_latency_ms', 500, 'p95_latency_ms', 1000),
  'the last day only');
select is(
  array(select s ->> 'model_id' from jsonb_array_elements(public.admin_model_stats(7)) s
        where s ->> 'model_id' like '%:test-model'),
  array['groq:test-model', 'workers-ai:test-model'], 'the busiest model first');
select is(
  array[(tests.stat(0, 'groq:test-model') ->> 'requests')::int,
        (tests.stat(400, 'groq:test-model') ->> 'requests')::int],
  array[15, 17], 'the span is kept to 1–30 days');
select ok(public.admin_database_size() > 0, 'the database''s size, in bytes');

-- An administrator whose session was signed out: the token alone is not enough.
select set_config('request.jwt.claims', jsonb_build_object(
  'sub', '25252525-2525-4525-8525-252525252525', 'role', 'authenticated',
  'app_metadata', jsonb_build_object('role', 'admin'),
  'session_id', gen_random_uuid(), 'aal', 'aal1')::text, true);
select throws_ok($$ select public.admin_model_stats(7) $$, '42501', 'admin_only',
  'a signed-out administrator sees nothing');
select throws_ok($$ select public.switch_model('groq:test-model', false) $$, '42501', null,
  'and switches nothing');

-- ── visitors and the server's secret key ─────────────────────────────────────────────────
reset role;
select tests.act_as_anon();
select throws_ok($$ select count(*) from public.model_switches $$, '42501', null,
  'a visitor can''t read the switches');
reset role;
set local role service_role;
select throws_ok($$ select public.admin_model_stats(7) $$, '42501', null,
  'the secret key can''t read the calls through this function either');
reset role;

select * from finish();
rollback;
