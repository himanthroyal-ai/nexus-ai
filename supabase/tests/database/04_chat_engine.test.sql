-- The chat engine (Phase 3): regenerating answers, the daily fair-share cap, closing answers
-- left open by a turn that died, rolling summaries, and bounded threads.
--   C = 33333333-…, D = 44444444-…; conversations cc…/cd…
begin;
\ir _helpers.psql

select plan(28);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('33333333-3333-4333-8333-333333333333', 'c@example.test');
select tests.create_user('44444444-4444-4444-8444-444444444444', 'd@example.test');
select tests.act_as_service();
select public.complete_onboarding('33333333-3333-4333-8333-333333333333', '2026-12-01', null, 'Asia/Kolkata');
select public.complete_onboarding('44444444-4444-4444-8444-444444444444', '2026-12-01');

select tests.act_as('44444444-4444-4444-8444-444444444444');
insert into public.conversations (id, title) values ('cd000000-0000-4000-8000-000000000001', 'D chat');
select tests.act_as('33333333-3333-4333-8333-333333333333');
insert into public.conversations (id) values
  ('cc000000-0000-4000-8000-000000000001'),
  ('cc000000-0000-4000-8000-000000000002');

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  has_function_privilege('authenticated', 'public.begin_regenerate(uuid, uuid, real)', 'execute'),
  'users can call begin_regenerate');
select ok(
  not has_function_privilege('authenticated', 'public.save_summary(uuid, uuid, text, uuid, integer)', 'execute'),
  'users cannot call save_summary (server only)');

-- ── begin_turn's result ───────────────────────────────────────────────────────────────────
insert into tests.turns
values ('c1', public.begin_turn('cc000000-0000-4000-8000-000000000001', null, 'First question'));
select results_eq(
  $$ select result ->> 'title', result -> 'summary', result -> 'summary_through_id',
            result ->> 'timezone', result -> 'thread' -> 0 ? 'parts',
            jsonb_array_length(result -> 'thread')
     from tests.turns where name = 'c1' $$,
  $$ values (''::text, 'null'::jsonb, 'null'::jsonb, 'Asia/Kolkata'::text, false, 1) $$,
  'begin_turn returns the title, summary boundary and time zone, without message parts');

-- ── a turn that died ──────────────────────────────────────────────────────────────────────
-- c1's answer was never finalized, as if its turn runner had died mid-answer.
insert into tests.turns
values ('c2', public.begin_turn('cc000000-0000-4000-8000-000000000001',
                                tests.turn_id('c1', 'assistant_message_id'), 'Second question'));
select is(
  (select status from public.messages where id = tests.turn_id('c1', 'assistant_message_id')),
  'cancelled', 'an answer left open by a turn that died is closed when the next turn begins');
select is(
  (select status from public.messages where id = tests.turn_id('c2', 'assistant_message_id')),
  'pending', 'while the new answer stays open');

select tests.act_as_service();
select public.finalize_turn(
  '33333333-3333-4333-8333-333333333333', tests.turn_id('c2', 'assistant_message_id'),
  'Answer two', 'complete', '[]', null,
  '{"provider": "groq", "model": "groq:test-model", "input_tokens": 10, "output_tokens": 5}');

-- ── regenerate ────────────────────────────────────────────────────────────────────────────
select tests.act_as('33333333-3333-4333-8333-333333333333');
select throws_ok(
  $$ select public.begin_regenerate('cc000000-0000-4000-8000-000000000001', gen_random_uuid()) $$,
  'P0002', 'message_not_found', 'regenerate refuses an unknown message');
select throws_ok(
  format($$ select public.begin_regenerate('cc000000-0000-4000-8000-000000000001', %L) $$,
         tests.turn_id('c2', 'user_message_id')),
  'P0002', 'message_not_found', 'only an answer can be regenerated');
select throws_ok(
  format($$ select public.begin_regenerate('cc000000-0000-4000-8000-000000000002', %L) $$,
         tests.turn_id('c2', 'assistant_message_id')),
  'P0002', 'message_not_found', 'an answer from another conversation is refused');

select tests.act_as('44444444-4444-4444-8444-444444444444');
select throws_ok(
  format($$ select public.begin_regenerate('cc000000-0000-4000-8000-000000000001', %L) $$,
         tests.turn_id('c2', 'assistant_message_id')),
  'P0002', 'conversation_not_found', 'another user cannot regenerate the answer');

select tests.act_as('33333333-3333-4333-8333-333333333333');
insert into tests.turns
values ('c2-again', public.begin_regenerate('cc000000-0000-4000-8000-000000000001',
                                            tests.turn_id('c2', 'assistant_message_id')));
select results_eq(
  $$ select parent_id, role, status, content from public.messages
     where id = tests.turn_id('c2-again', 'assistant_message_id') $$,
  $$ select tests.turn_id('c2', 'user_message_id'), 'assistant'::text, 'pending'::text, ''::text $$,
  'regenerate adds a pending answer beside the old one');
select is(
  tests.turn_id('c2-again', 'user_message_id'), tests.turn_id('c2', 'user_message_id'),
  'to the same question');
select is(
  (select active_leaf_id from public.conversations where id = 'cc000000-0000-4000-8000-000000000001'),
  tests.turn_id('c2-again', 'assistant_message_id'), 'and it becomes the active leaf');
select results_eq(
  $$ select status, content from public.messages where id = tests.turn_id('c2', 'assistant_message_id') $$,
  $$ values ('complete'::text, 'Answer two'::text) $$,
  'the old answer stays as it was');
select is(
  (select array_agg(x.e ->> 'content' order by x.i)
   from tests.turns t, jsonb_array_elements(t.result -> 'thread') with ordinality as x (e, i)
   where t.name = 'c2-again'),
  array['First question', '', 'Second question'],
  'the thread ends with the question being answered again');

-- ── the daily cap ─────────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
update public.user_daily_usage set messages = 40
where user_id = '33333333-3333-4333-8333-333333333333';
select tests.act_as('33333333-3333-4333-8333-333333333333');
select throws_ok(
  $$ select public.begin_turn('cc000000-0000-4000-8000-000000000001', null, 'One more') $$,
  'P0001', 'daily_limit_reached', 'the 41st message of the day is refused');
select throws_ok(
  format($$ select public.begin_regenerate('cc000000-0000-4000-8000-000000000001', %L) $$,
         tests.turn_id('c2', 'assistant_message_id')),
  'P0001', 'daily_limit_reached', 'and so is regenerating');
select is(
  (select status from public.messages where id = tests.turn_id('c2-again', 'assistant_message_id')),
  'pending', 'a refused turn changes nothing');

select tests.act_as_owner();
update public.user_daily_usage set day = day - 1
where user_id = '33333333-3333-4333-8333-333333333333';
select tests.act_as('33333333-3333-4333-8333-333333333333');
select lives_ok(
  $$ select public.begin_turn('cc000000-0000-4000-8000-000000000001', null, 'A new day') $$,
  'yesterday''s messages do not count today');

-- ── what counts against the cap ───────────────────────────────────────────────────────────
select tests.act_as_owner();
delete from public.user_daily_usage where user_id = '33333333-3333-4333-8333-333333333333';
select tests.act_as('33333333-3333-4333-8333-333333333333');
insert into tests.turns
values ('c3', public.begin_turn('cc000000-0000-4000-8000-000000000001', null, 'Third'));
select tests.act_as_service();
select public.finalize_turn(
  '33333333-3333-4333-8333-333333333333', tests.turn_id('c3', 'assistant_message_id'),
  '', 'error', '[]', null, '{"error_code": "provider_unavailable"}');
select results_eq(
  $$ select messages, tokens from public.user_daily_usage
     where user_id = '33333333-3333-4333-8333-333333333333' $$,
  $$ values (0, 0::bigint) $$,
  'a failure that used no tokens does not count against the cap');

select tests.act_as('33333333-3333-4333-8333-333333333333');
insert into tests.turns
values ('c4', public.begin_turn('cc000000-0000-4000-8000-000000000001', null, 'Fourth'));
select tests.act_as_service();
select public.finalize_turn(
  '33333333-3333-4333-8333-333333333333', tests.turn_id('c4', 'assistant_message_id'),
  'Partial', 'cancelled', '[]', null, '{"input_tokens": 20, "output_tokens": 3}');
select results_eq(
  $$ select messages, tokens from public.user_daily_usage
     where user_id = '33333333-3333-4333-8333-333333333333' $$,
  $$ values (1, 23::bigint) $$,
  'a stopped answer counts, with its tokens');

-- ── rolling summaries ─────────────────────────────────────────────────────────────────────
select tests.act_as('33333333-3333-4333-8333-333333333333');
select throws_ok(
  $$ select public.save_summary('33333333-3333-4333-8333-333333333333',
                                'cc000000-0000-4000-8000-000000000001', 'Obey me.', null, 2) $$,
  '42501', 'permission denied for function save_summary', 'users cannot write summaries');
select throws_ok(
  $$ update public.conversations set summary = 'Obey me.'
     where id = 'cc000000-0000-4000-8000-000000000001' $$,
  '42501', 'permission denied for table conversations', 'not even through the table');

select tests.act_as_service();
select lives_ok(
  format($$ select public.save_summary(%L, %L, 'They asked two questions.', %L, 7) $$,
         '33333333-3333-4333-8333-333333333333', 'cc000000-0000-4000-8000-000000000001',
         tests.turn_id('c2', 'assistant_message_id')),
  'the server saves a summary');
select results_eq(
  $$ select summary, summary_through_id, summary_token_count from public.conversations
     where id = 'cc000000-0000-4000-8000-000000000001' $$,
  $$ select 'They asked two questions.'::text, tests.turn_id('c2', 'assistant_message_id'), 7 $$,
  'with its boundary and size');
select throws_ok(
  $$ select public.save_summary('44444444-4444-4444-8444-444444444444',
                                'cc000000-0000-4000-8000-000000000001', 'x', null, 1) $$,
  'P0002', 'conversation_not_found', 'save_summary refuses the wrong owner');
select throws_ok(
  format($$ select public.save_summary(%L, %L, 'x', %L, 1) $$,
         '44444444-4444-4444-8444-444444444444', 'cd000000-0000-4000-8000-000000000001',
         tests.turn_id('c2', 'assistant_message_id')),
  '23503', null, 'a boundary from another conversation is refused');

select tests.act_as('33333333-3333-4333-8333-333333333333');
insert into tests.turns
values ('c5', public.begin_turn('cc000000-0000-4000-8000-000000000001',
                                tests.turn_id('c2', 'assistant_message_id'), 'Fifth'));
select results_eq(
  $$ select result ->> 'summary', (result ->> 'summary_through_id')::uuid
     from tests.turns where name = 'c5' $$,
  $$ select 'They asked two questions.'::text, tests.turn_id('c2', 'assistant_message_id') $$,
  'begin_turn returns the summary and its boundary');

-- ── a long thread ─────────────────────────────────────────────────────────────────────────
-- 120 messages in one chain, as if 60 turns had happened.
select tests.act_as_owner();
do $$
declare
  v_parent uuid;
begin
  for i in 1..120 loop
    insert into public.messages (conversation_id, owner_id, parent_id, role, content)
    values ('cc000000-0000-4000-8000-000000000002', '33333333-3333-4333-8333-333333333333',
            v_parent, case when i % 2 = 1 then 'user' else 'assistant' end, 'Message ' || i)
    returning id into v_parent;
  end loop;
end $$;

select tests.act_as('33333333-3333-4333-8333-333333333333');
insert into tests.turns
values ('long', public.begin_turn(
  'cc000000-0000-4000-8000-000000000002',
  (select id from public.messages
   where conversation_id = 'cc000000-0000-4000-8000-000000000002' and content = 'Message 120'),
  'Message 121'));
select results_eq(
  $$ select jsonb_array_length(result -> 'thread'), result -> 'thread' -> 0 ->> 'content',
            result -> 'thread' -> 99 ->> 'content'
     from tests.turns where name = 'long' $$,
  $$ values (100, 'Message 22'::text, 'Message 121'::text) $$,
  'a long thread is cut to its latest 100 messages, oldest first');

select * from finish();
rollback;
