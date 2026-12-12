-- The model picker (Phase 4): an answer keeps the fallback its stream showed, and each user
-- reads today's messages against the cap that applies now.
--   G = 77777777-…, H = 88888888-…; conversation cg…
begin;
\ir _helpers.psql

select plan(12);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('77777777-7777-4777-8777-777777777777', 'g@example.test');
select tests.create_user('88888888-8888-4888-8888-888888888888', 'h@example.test');
select tests.act_as_service();
select public.complete_onboarding('77777777-7777-4777-8777-777777777777', '2026-12-01');

select tests.act_as('77777777-7777-4777-8777-777777777777');
insert into public.conversations (id) values ('cf100000-0000-4000-8000-000000000001');
insert into tests.turns
values ('g1', public.begin_turn('cf100000-0000-4000-8000-000000000001', null, 'First'));

-- ── the fallback notice ───────────────────────────────────────────────────────────────────
select ok(
  has_column_privilege('authenticated', 'public.messages', 'fallback_from', 'select')
  and not has_column_privilege('authenticated', 'public.messages', 'fallback_from', 'update')
  and not has_column_privilege('authenticated', 'public.messages', 'fallback_reason', 'insert'),
  'users read the notice, and only the server writes it');

select tests.act_as_service();
select lives_ok(
  format($$ select public.finalize_turn(%L, %L, 'An answer', 'complete', '[]', null, %L) $$,
         '77777777-7777-4777-8777-777777777777', tests.turn_id('g1', 'assistant_message_id'),
         jsonb_build_object(
           'provider', 'groq', 'model', 'groq:openai/gpt-oss-20b', 'outcome', 'ok',
           'trace_id', repeat('c', 32),
           'fallback_notice', jsonb_build_object('from', 'gemini:gemini-4-hydrogen',
                                                 'reason', 'no_consent'))),
  'the server saves an answer that another model wrote than the one chosen');
select results_eq(
  $$ select fallback_from, fallback_reason from public.messages
     where id = tests.turn_id('g1', 'assistant_message_id') $$,
  $$ values ('gemini:gemini-4-hydrogen'::text, 'no_consent'::text) $$,
  'the answer keeps the notice: which model was replaced, and why');
-- One answer at a time in a conversation: the next turn starts once this one is saved.
select tests.act_as('77777777-7777-4777-8777-777777777777');
insert into tests.turns
values ('g2', public.begin_turn('cf100000-0000-4000-8000-000000000001', null, 'Second'));
select tests.act_as_service();
select public.finalize_turn(
  '77777777-7777-4777-8777-777777777777', tests.turn_id('g2', 'assistant_message_id'),
  'Another', 'complete', '[]', null,
  jsonb_build_object('provider', 'groq', 'model', 'groq:openai/gpt-oss-120b'));
select results_eq(
  $$ select fallback_from, fallback_reason from public.messages
     where id = tests.turn_id('g2', 'assistant_message_id') $$,
  $$ values (null::text, null::text) $$,
  'an answer without a fallback has no notice');

select tests.act_as_owner();
select throws_ok(
  format($$ update public.messages set fallback_from = 'groq:openai/gpt-oss-120b'
            where id = %L $$, tests.turn_id('g2', 'assistant_message_id')),
  '23514', null, 'a notice names both the model and the reason');
select throws_ok(
  format($$ update public.messages set fallback_from = 'groq:openai/gpt-oss-120b',
                                       fallback_reason = 'it_felt_like_it'
            where id = %L $$, tests.turn_id('g2', 'assistant_message_id')),
  '23514', null, 'and the reason is one the app knows');

-- ── daily_usage ───────────────────────────────────────────────────────────────────────────
select ok(
  has_function_privilege('authenticated', 'public.daily_usage(real)', 'execute')
  and not has_function_privilege('anon', 'public.daily_usage(real)', 'execute'),
  'signed-in users, and only they, read their usage');

select tests.act_as('77777777-7777-4777-8777-777777777777');
select is(
  public.daily_usage(),
  '{"messages": 2, "cap": 40, "full_cap": 40}'::jsonb,
  'today''s answers against the full cap, when the free capacity is unknown');
select is(
  public.daily_usage(1), public.daily_usage(),
  'or while at least half of it is left');
select is(
  public.daily_usage(0.25) -> 'cap', '20'::jsonb,
  'below half, the cap shrinks with the capacity left, as begin_turn counts it');

select tests.act_as('88888888-8888-4888-8888-888888888888');
select is(
  public.daily_usage() -> 'messages', '0'::jsonb,
  'each user reads only their own count');

select tests.act_as_anon();
select throws_ok(
  $$ select public.daily_usage() $$, '42501', null, 'anonymous callers cannot read any');

select * from finish();
rollback;
