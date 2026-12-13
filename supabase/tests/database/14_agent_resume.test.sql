-- Carrying agent runs on (Phase 7): a run's later requests get the prompt its first one had.
-- resume_agent_run returns the turn's context with the run: the thread up to the question, the
-- user's settings, and the memories the run's prompt held, less any forgotten meanwhile.
--   R = 14141414-…, S = 41414141-…; conversations d8…01 and d8…02 (turns a, b); runs e8…
begin;
\ir _helpers.psql

select plan(12);

-- The run as the Worker starts it, for the answer turn p_turn made in conversation p_conv.
create function tests.started(p_conv uuid, p_turn text, p_more jsonb default '{}')
returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'status', 'running', 'conversation_id', p_conv,
    'message_id', tests.turn_id(p_turn, 'assistant_message_id'),
    'goal', 'Do the thing', 'trace_id', repeat('0f', 16), 'max_iterations', 8) || p_more;
$$;

-- Results of resume_agent_run calls.
create table tests.resumed (name text primary key, result jsonb not null);
grant select, insert on tests.resumed to service_role;

grant execute on all functions in schema tests to authenticated, service_role;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('14141414-1414-4414-8414-141414141414', 'r@example.test');
select tests.create_user('41414141-4141-4141-8141-414141414141', 's@example.test');
select tests.act_as_service();
select public.complete_onboarding('14141414-1414-4414-8414-141414141414', '2026-12-01');
select public.complete_onboarding('41414141-4141-4141-8141-414141414141', '2026-12-01');

select tests.act_as_owner();
insert into public.memory_items (id, owner_id, kind, content) values
  ('f8000000-0000-4000-8000-000000000001', '14141414-1414-4414-8414-141414141414', 'fact',
   'Has a dog named Bruno'),
  ('f8000000-0000-4000-8000-000000000002', '14141414-1414-4414-8414-141414141414',
   'preference', 'Prefers metric units'),
  ('f8000000-0000-4000-8000-000000000003', '14141414-1414-4414-8414-141414141414', 'fact',
   'Lives in Pune'),
  ('f8000000-0000-4000-8000-000000000004', '41414141-4141-4141-8141-414141414141', 'fact',
   'S''s own memory');

select tests.act_as('14141414-1414-4414-8414-141414141414');
insert into public.conversations (id) values
  ('d8000000-0000-4000-8000-000000000001'), ('d8000000-0000-4000-8000-000000000002');
insert into tests.turns values
  ('a', public.begin_turn('d8000000-0000-4000-8000-000000000001', null, 'Plan my week')),
  ('b', public.begin_turn('d8000000-0000-4000-8000-000000000002', null, 'Sum the costs'));

-- ── the memories a run's prompt holds ─────────────────────────────────────────────────────
select ok(
  not has_column_privilege('authenticated', 'public.agent_runs', 'memory_ids', 'select'),
  'users can''t read which memories a run holds, as they can''t read its state');

select tests.act_as_service();
-- Another user's memory among them: the Worker never sends one, and it would never come back.
select public.agent_checkpoint('14141414-1414-4414-8414-141414141414',
  'e8000000-0000-4000-8000-000000000001',
  tests.started('d8000000-0000-4000-8000-000000000001', 'a', jsonb_build_object('memory_ids',
    jsonb_build_array('f8000000-0000-4000-8000-000000000003',
                      'f8000000-0000-4000-8000-000000000001',
                      'f8000000-0000-4000-8000-000000000004',
                      'f8000000-0000-4000-8000-000000000002'))));
select is(
  (select memory_ids from public.agent_runs where id = 'e8000000-0000-4000-8000-000000000001'),
  array['f8000000-0000-4000-8000-000000000003', 'f8000000-0000-4000-8000-000000000001',
        'f8000000-0000-4000-8000-000000000004', 'f8000000-0000-4000-8000-000000000002']::uuid[],
  'the first checkpoint saves the memories the prompt holds, best first');
select public.agent_checkpoint('14141414-1414-4414-8414-141414141414',
  'e8000000-0000-4000-8000-000000000001', '{"status": "paused", "state": {"version": 1}}');
select is(
  (select cardinality(memory_ids) from public.agent_runs
   where id = 'e8000000-0000-4000-8000-000000000001'),
  4, 'a later checkpoint keeps them');

-- ── carrying the run on ───────────────────────────────────────────────────────────────────
-- The user forgets one memory while the run waits.
select public.forget_memories('14141414-1414-4414-8414-141414141414',
  'f8000000-0000-4000-8000-000000000001');
select throws_ok(
  $$ select public.resume_agent_run('14141414-1414-4414-8414-141414141414',
       'd8000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000001') $$,
  'P0002', 'run_not_found', 'a run carries on only in its own conversation');
insert into tests.resumed values ('first', public.resume_agent_run(
  '14141414-1414-4414-8414-141414141414', 'd8000000-0000-4000-8000-000000000001',
  'e8000000-0000-4000-8000-000000000001'));

select is(
  (select jsonb_path_query_array(result, '$.context.memories[*].content')
   from tests.resumed where name = 'first'),
  '["Lives in Pune", "Prefers metric units"]'::jsonb,
  'its memories come back in its order, less one forgotten and any other user''s');
select is(
  (select jsonb_path_query_array(result, '$.context.memories[*].standing')
          || jsonb_path_query_array(result, '$.context.memories[*].similarity')
   from tests.resumed where name = 'first'),
  '[false, true, 0, 0]'::jsonb,
  'a preference stands, and nothing compares them to the message again');
select is(
  (select jsonb_build_array(result #>> '{context,user_message_id}',
                            result #>> '{context,assistant_message_id}')
   from tests.resumed where name = 'first'),
  jsonb_build_array(tests.turn_id('a', 'user_message_id'),
                    tests.turn_id('a', 'assistant_message_id')),
  'the context is the run''s answer''s, and its question''s');
select is(
  (select jsonb_build_array(result #>> '{context,thread,-1,content}',
                            result #>> '{context,thread,-1,role}',
                            result #>> '{context,preferences,memory_enabled}')
   from tests.resumed where name = 'first'),
  '["Plan my week", "user", "true"]'::jsonb,
  'its thread ends with the question, and the user''s settings come with it');

-- ── memory off ────────────────────────────────────────────────────────────────────────────
select public.agent_checkpoint('14141414-1414-4414-8414-141414141414',
  'e8000000-0000-4000-8000-000000000002',
  tests.started('d8000000-0000-4000-8000-000000000002', 'b', jsonb_build_object(
    'status', 'paused', 'memory_ids', jsonb_build_array('f8000000-0000-4000-8000-000000000003'))));
update public.user_preferences set memory_enabled = false
where user_id = '14141414-1414-4414-8414-141414141414';
select is(
  public.resume_agent_run('14141414-1414-4414-8414-141414141414',
    'd8000000-0000-4000-8000-000000000002',
    'e8000000-0000-4000-8000-000000000002') #> '{context,memories}',
  '[]'::jsonb, 'no memory comes back once the user turns memory off');

select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L) $$,
         '14141414-1414-4414-8414-141414141414', 'e8000000-0000-4000-8000-000000000002',
         jsonb_build_object('status', 'running', 'memory_ids',
           (select jsonb_agg(gen_random_uuid()) from generate_series(1, 21)))),
  '23514', null, 'a run holds at most 20 memories');

-- ── a memory the user asked for ───────────────────────────────────────────────────────────
-- The save_memory tool saves what the user asked for and approved, even with automatic
-- remembering off; never with memory off.
update public.user_preferences set memory_enabled = true, memory_auto_extract = false
where user_id = '14141414-1414-4414-8414-141414141414';
select is(
  public.save_memories('14141414-1414-4414-8414-141414141414', null, null, 'test-embedding@512',
    jsonb_build_array(jsonb_build_object('action', 'add', 'kind', 'preference',
      'content', 'Prefers tea', 'importance', 0.8, 'confidence', 1,
      'embedding', tests.unit(1)::text)),
    0.98, true) ->> 'added',
  '1', 'a memory the user asked for is saved with automatic remembering off');
update public.user_preferences set memory_enabled = false
where user_id = '14141414-1414-4414-8414-141414141414';
select is(
  public.save_memories('14141414-1414-4414-8414-141414141414', null, null, 'test-embedding@512',
    jsonb_build_array(jsonb_build_object('action', 'add', 'kind', 'fact',
      'content', 'Plays chess', 'importance', 0.8, 'confidence', 1,
      'embedding', tests.unit(2)::text)),
    0.98, true) -> 'refused',
  '["memory_off"]'::jsonb, 'but never with memory off');

select * from finish();
rollback;
