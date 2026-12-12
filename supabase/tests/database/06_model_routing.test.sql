-- Model routing (Phase 4): a turn learns the conversation's chosen model, and finalize_turn
-- records the calls that failed before the answer.
--   E = 55555555-…; conversation ce…
begin;
\ir _helpers.psql

select plan(8);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('55555555-5555-4555-8555-555555555555', 'e@example.test');
select tests.act_as_service();
select public.complete_onboarding('55555555-5555-4555-8555-555555555555', '2026-12-01');

select tests.act_as('55555555-5555-4555-8555-555555555555');
insert into public.conversations (id) values ('ce000000-0000-4000-8000-000000000001');

-- ── the chosen model ──────────────────────────────────────────────────────────────────────
insert into tests.turns
values ('e1', public.begin_turn('ce000000-0000-4000-8000-000000000001', null, 'First'));
select results_eq(
  $$ select result -> 'model_preference', result -> 'preferences' ->> 'default_model',
            result -> 'preferences' -> 'allow_training_providers'
     from tests.turns where name = 'e1' $$,
  $$ values ('null'::jsonb, 'auto'::text, 'false'::jsonb) $$,
  'begin_turn says no model was chosen: Auto, and no consent to training providers');

-- ── a fallback ────────────────────────────────────────────────────────────────────────────
select tests.act_as_service();
select lives_ok(
  format($$ select public.finalize_turn(%L, %L, 'An answer', 'complete', '[]', null, %L) $$,
         '55555555-5555-4555-8555-555555555555', tests.turn_id('e1', 'assistant_message_id'),
         jsonb_build_object(
           'provider', 'workers-ai', 'model', 'workers-ai:@cf/openai/gpt-oss-120b',
           'input_tokens', 40, 'output_tokens', 9, 'latency_ms', 2100,
           'trace_id', repeat('b', 32), 'outcome', 'fallback',
           'fallback_from', 'groq:openai/gpt-oss-120b',
           'attempts', jsonb_build_array(
             jsonb_build_object('provider', 'groq', 'model', 'groq:openai/gpt-oss-120b',
                                'outcome', 'rate_limited', 'latency_ms', 180)))),
  'the server saves an answer written after a fallback');
select results_eq(
  $$ select model_id, outcome, fallback_from, input_tokens, output_tokens, latency_ms
     from public.model_usage where trace_id = repeat('b', 32) order by id $$,
  $$ values ('groq:openai/gpt-oss-120b'::text, 'rate_limited'::text, null::text, 0, 0, 180),
            ('workers-ai:@cf/openai/gpt-oss-120b', 'fallback', 'groq:openai/gpt-oss-120b',
             40, 9, 2100) $$,
  'each call is recorded: the failed one with no tokens, then the answer and what it replaced');
select results_eq(
  $$ select provider, model, input_tokens, output_tokens from public.messages
     where id = tests.turn_id('e1', 'assistant_message_id') $$,
  $$ values ('workers-ai'::text, 'workers-ai:@cf/openai/gpt-oss-120b'::text, 40, 9) $$,
  'the answer names the model that wrote it');
select results_eq(
  $$ select messages, tokens from public.user_daily_usage
     where user_id = '55555555-5555-4555-8555-555555555555' $$,
  $$ values (1, 49::bigint) $$,
  'and it counts once against the daily cap');

-- ── the chosen model, once there is one ───────────────────────────────────────────────────
select tests.act_as('55555555-5555-4555-8555-555555555555');
update public.conversations set model_preference = 'workers-ai:@cf/openai/gpt-oss-120b'
where id = 'ce000000-0000-4000-8000-000000000001';
insert into tests.turns
values ('e2', public.begin_turn('ce000000-0000-4000-8000-000000000001', null, 'Second'));
select is(
  (select result ->> 'model_preference' from tests.turns where name = 'e2'),
  'workers-ai:@cf/openai/gpt-oss-120b',
  'and the model the user chose for the conversation, once they chose one');

select tests.act_as_service();

-- ── bounds ────────────────────────────────────────────────────────────────────────────────
select public.finalize_turn(
  '55555555-5555-4555-8555-555555555555', tests.turn_id('e2', 'assistant_message_id'),
  '', 'error', '[]', null,
  jsonb_build_object(
    'error_code', 'provider_unavailable', 'trace_id', repeat('c', 32),
    'attempts', (select jsonb_agg(jsonb_build_object(
                   'provider', 'groq', 'model', 'groq:openai/gpt-oss-120b',
                   'outcome', 'error', 'latency_ms', n))
                 from generate_series(1, 12) as n)));
select is(
  (select count(*)::int from public.model_usage where trace_id = repeat('c', 32)),
  8, 'at most 8 failed calls are recorded for one answer');

select tests.act_as('55555555-5555-4555-8555-555555555555');
insert into tests.turns
values ('e3', public.begin_turn('ce000000-0000-4000-8000-000000000001', null, 'Third'));
select tests.act_as_service();
select throws_ok(
  format($$ select public.finalize_turn(%L, %L, '', 'error', '[]', null, %L) $$,
         '55555555-5555-4555-8555-555555555555', tests.turn_id('e3', 'assistant_message_id'),
         jsonb_build_object('attempts', jsonb_build_array(
           jsonb_build_object('provider', 'groq', 'model', 'groq:openai/gpt-oss-120b',
                              'outcome', 'exploded')))),
  '23514', null, 'a failed call with an unknown outcome is refused');

select * from finish();
rollback;
