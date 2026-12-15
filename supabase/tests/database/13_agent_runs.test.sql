-- Agent runs (Phase 7): a run is saved as it goes, by the server only. It pauses for the
-- user's approval or for the next request, and carries on from where it stopped. A decision
-- is taken once, and only for the run's owner. An answer that stops ends its run; runs left
-- behind are ended and old ones deleted. The tool definitions mirror the code's.
--   P = 13131313-…, Q = 31313131-…; conversations d7…01 to d7…08 (turns a to h); runs e7…
begin;
\ir _helpers.psql

select plan(48);

-- One passage for insert_document_chunks.
create function tests.chunk(p_ordinal integer, p_content text, p_vector extensions.halfvec)
returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'ordinal', p_ordinal, 'content', p_content, 'token_count', 10, 'char_start', 0,
    'char_end', char_length(p_content), 'flagged', false, 'embedding', p_vector::text);
$$;

-- A ready text document with these passages.
create function tests.ready_document(p_owner uuid, p_title text, p_chunks jsonb) returns uuid
language plpgsql as $$
declare
  v_id uuid;
begin
  v_id := (public.create_document(
    p_owner, p_title, p_title || '.txt', 'text/plain', 1000,
    encode(sha256(convert_to(p_title, 'UTF8')), 'hex'), 'test 1', null, 'en', 'english',
    jsonb_array_length(p_chunks), 30) -> 'document' ->> 'id')::uuid;
  perform public.insert_document_chunks(p_owner, v_id, 'test-embedding@512', p_chunks);
  perform public.finish_document(p_owner, v_id);
  return v_id;
end $$;

create function tests.chunk_id(p_title text, p_ordinal integer) returns uuid
language sql stable as $$
  select c.id from public.document_chunks c join public.documents d on d.id = c.document_id
  where d.title = p_title and c.ordinal = p_ordinal;
$$;

-- The run as the Worker starts it, for the answer turn p_turn made in conversation p_conv.
create function tests.started(p_conv uuid, p_turn text, p_status text default 'running')
returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'status', p_status, 'conversation_id', p_conv,
    'message_id', tests.turn_id(p_turn, 'assistant_message_id'),
    'goal', 'Do the thing', 'trace_id', repeat('0f', 16), 'max_iterations', 8);
$$;

-- A step that calls a tool.
create function tests.call(p_step integer, p_tool text, p_status text, p_more jsonb default '{}')
returns jsonb
language sql immutable as $$
  select jsonb_build_object('step', p_step, 'kind', 'tool', 'tool', p_tool,
                            'call_id', 'call_' || p_step, 'input', '{"x": 1}'::jsonb,
                            'status', p_status) || p_more;
$$;

-- Results of resume_agent_run calls.
create table tests.resumed (name text primary key, result jsonb not null);
grant select, insert on tests.resumed to service_role;

grant execute on all functions in schema tests to authenticated, service_role;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('13131313-1313-4313-8313-131313131313', 'p@example.test');
select tests.create_user('31313131-3131-4131-8131-313131313131', 'q@example.test');
select tests.act_as_service();
select public.complete_onboarding('13131313-1313-4313-8313-131313131313', '2026-12-01');
select public.complete_onboarding('31313131-3131-4131-8131-313131313131', '2026-12-01');
select tests.ready_document('13131313-1313-4313-8313-131313131313', 'Handbook',
  jsonb_build_array(
    tests.chunk(0, 'Late returns cost 50 rupees a day.', tests.unit(1)),
    tests.chunk(1, 'Members may bring two guests.', tests.unit(2)),
    tests.chunk(2, 'The library opens at nine.', tests.unit(3))));
select tests.ready_document('31313131-3131-4131-8131-313131313131', 'Secret',
  jsonb_build_array(tests.chunk(0, 'Q''s own passage.', tests.unit(1))));

select tests.act_as('13131313-1313-4313-8313-131313131313');
insert into public.conversations (id)
select ('d7000000-0000-4000-8000-00000000000' || n)::uuid from generate_series(1, 9) n;
insert into tests.turns
select chr(96 + n),
       public.begin_turn(('d7000000-0000-4000-8000-00000000000' || n)::uuid, null, 'Task ' || n)
from generate_series(1, 9) n;

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  not has_function_privilege('authenticated',
    'public.agent_checkpoint(uuid, uuid, jsonb, jsonb, text)', 'execute')
  and not has_function_privilege('authenticated',
    'public.resume_agent_run(uuid, uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.agent_cleanup(integer)', 'execute')
  and has_function_privilege('service_role',
    'public.agent_checkpoint(uuid, uuid, jsonb, jsonb, text)', 'execute')
  and has_function_privilege('service_role',
    'public.resume_agent_run(uuid, uuid, uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.agent_cleanup(integer)', 'execute'),
  'only the server writes runs, and takes decisions on them for their owners');
select throws_ok(
  $$ update public.agent_runs set status = 'running' $$, '42501', null,
  'users cannot change a run, even their own');

-- ── a run starts with the answer it writes ────────────────────────────────────────────────
select tests.act_as_service();
select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L) $$,
         '31313131-3131-4131-8131-313131313131', 'e7000000-0000-4000-8000-000000000001',
         tests.started('d7000000-0000-4000-8000-000000000001', 'a')),
  'P0001', 'answer_not_open', 'a run starts only for its owner''s answer');
select is(
  public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
    'e7000000-0000-4000-8000-000000000001',
    tests.started('d7000000-0000-4000-8000-000000000001', 'a'),
    jsonb_build_array(
      jsonb_build_object('step', 0, 'kind', 'plan', 'output', '{"steps": ["Add", "Save"]}'::jsonb,
                         'summary', 'Planned 2 steps', 'status', 'succeeded'),
      tests.call(1, 'calculator', 'succeeded',
                 '{"output": {"result": "4"}, "summary": "Calculated 2 + 2", "latency_ms": 3}'),
      tests.call(2, 'frobnicate', 'failed',
                 '{"error_code": "unknown_tool", "error": "There is no tool frobnicate."}'))),
  'running', 'the first checkpoint starts the run, with its first steps');
select results_eq(
  $$ select step, kind, tool_id, tool_name, status from public.tool_executions
     where run_id = 'e7000000-0000-4000-8000-000000000001' order by step $$,
  $$ values (0, 'plan'::text, null::text, null::text, 'succeeded'::text),
            (1, 'tool', 'calculator', null, 'succeeded'),
            (2, 'tool', null, 'frobnicate', 'failed') $$,
  'a step names its tool by definition, or by the name called when there is none');
select throws_ok(
  $$ select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
       'e7000000-0000-4000-8000-000000000001', '{"status": "thinking"}') $$,
  '22023', 'invalid_checkpoint', 'a run''s status is one the server knows');
select throws_ok(
  $$ select public.agent_checkpoint('31313131-3131-4131-8131-313131313131',
       'e7000000-0000-4000-8000-000000000001', '{"status": "running"}') $$,
  'P0002', 'run_not_found', 'another user''s run reads as not found');

-- ── pausing for approval ──────────────────────────────────────────────────────────────────
select throws_ok(
  $$ select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
       'e7000000-0000-4000-8000-000000000001', '{"status": "awaiting_approval"}') $$,
  '22023', 'invalid_checkpoint', 'a run awaits approval only of a step waiting for it');
select is(
  public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
    'e7000000-0000-4000-8000-000000000001',
    '{"status": "awaiting_approval", "iterations": 2, "tool_calls": 3, "state": {"messages": 3}}',
    jsonb_build_array(tests.call(3, 'save_memory', 'awaiting_approval',
                                 '{"action": "Save to your memory: “Likes tea”"}')),
    'Let me save that.'),
  'awaiting_approval', 'a run pauses for approval of one call');
select is(
  (select content from public.messages where id = tests.turn_id('a', 'assistant_message_id')),
  'Let me save that.', 'keeping the answer''s words so far');
select throws_ok(
  $$ select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
       'e7000000-0000-4000-8000-000000000001', '{"status": "running"}') $$,
  'P0001', 'run_not_running', 'and carries on only once the decision is taken');

-- ── users read their runs, but not the state ──────────────────────────────────────────────
select tests.act_as('13131313-1313-4313-8313-131313131313');
select results_eq(
  $$ select status, iterations, tool_calls, goal from public.agent_runs
     where id = 'e7000000-0000-4000-8000-000000000001' $$,
  $$ values ('awaiting_approval'::text, 2, 3, 'Do the thing'::text) $$,
  'the owner reads their run');
select throws_ok(
  $$ select state from public.agent_runs $$, '42501', null,
  'but not the state it resumes from');
select is(
  (select action from public.tool_executions
   where run_id = 'e7000000-0000-4000-8000-000000000001' and step = 3),
  'Save to your memory: “Likes tea”', 'and the exact action waiting for their approval');
select tests.act_as('31313131-3131-4131-8131-313131313131');
select is(
  (select count(*)::int from public.agent_runs)
  + (select count(*)::int from public.tool_executions),
  0, 'another user sees none of it');

-- ── deciding ──────────────────────────────────────────────────────────────────────────────
select tests.act_as_service();
select throws_ok(
  $$ select public.resume_agent_run('31313131-3131-4131-8131-313131313131',
       'd7000000-0000-4000-8000-000000000001',
       'e7000000-0000-4000-8000-000000000001', 'approve') $$,
  'P0002', 'run_not_found', 'only the run''s owner decides: to anyone else it is not found');
select throws_ok(
  $$ select public.resume_agent_run('13131313-1313-4313-8313-131313131313',
       'd7000000-0000-4000-8000-000000000001',
       'e7000000-0000-4000-8000-000000000001') $$,
  'P0001', 'decision_required', 'a run waiting for approval needs a decision');
select throws_ok(
  $$ select public.resume_agent_run('13131313-1313-4313-8313-131313131313',
       'd7000000-0000-4000-8000-000000000001',
       'e7000000-0000-4000-8000-000000000001', 'maybe') $$,
  'P0001', 'decision_required', 'which is to approve or to deny');
insert into tests.resumed values
  ('approved', public.resume_agent_run('13131313-1313-4313-8313-131313131313',
                                       'd7000000-0000-4000-8000-000000000001',
                                       'e7000000-0000-4000-8000-000000000001', 'approve'));
select is(
  (select jsonb_build_object('run', result #>> '{run,status}', 'state', result #> '{run,state}',
                             'decided', (result -> 'decided') - 'input')
   from tests.resumed where name = 'approved'),
  jsonb_build_object(
    'run', 'running', 'state', '{"messages": 3}'::jsonb,
    'decided', jsonb_build_object('step', 3, 'tool', 'save_memory', 'call_id', 'call_3',
                                  'action', 'Save to your memory: “Likes tea”',
                                  'status', 'running')),
  'approving carries the run on from its state, with the call to make');
select isnt(
  (select approved_at from public.tool_executions
   where run_id = 'e7000000-0000-4000-8000-000000000001' and step = 3),
  null, 'and records when it was approved');
select throws_ok(
  $$ select public.resume_agent_run('13131313-1313-4313-8313-131313131313',
       'd7000000-0000-4000-8000-000000000001',
       'e7000000-0000-4000-8000-000000000001', 'approve') $$,
  'P0001', 'run_not_resumable', 'a decision is taken once');
select is(
  public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
    'e7000000-0000-4000-8000-000000000001', '{"status": "running"}',
    jsonb_build_array(tests.call(3, 'save_memory', 'succeeded', '{"summary": "Saved to memory"}'),
                      tests.call(1, 'calculator', 'failed'))),
  'running', 'the approved call runs');
select results_eq(
  $$ select step, status, action is not null from public.tool_executions
     where run_id = 'e7000000-0000-4000-8000-000000000001' and step in (1, 3) order by step $$,
  $$ values (1, 'succeeded'::text, false), (3, 'succeeded', true) $$,
  'and its step is saved, keeping its action; a step that ended stays as it ended');

-- ── denying ───────────────────────────────────────────────────────────────────────────────
select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000002',
  tests.started('d7000000-0000-4000-8000-000000000002', 'b', 'awaiting_approval'),
  jsonb_build_array(tests.call(0, 'add_to_knowledge_base', 'awaiting_approval',
    '{"action": "Add “Lease.pdf” to the knowledge base “Flat”"}')));
insert into tests.resumed values
  ('denied', public.resume_agent_run('13131313-1313-4313-8313-131313131313',
                                     'd7000000-0000-4000-8000-000000000002',
                                     'e7000000-0000-4000-8000-000000000002', 'deny'));
select results_eq(
  $$ select e.status, e.error_code, e.approved_at, r.status
     from public.tool_executions e join public.agent_runs r on r.id = e.run_id
     where r.id = 'e7000000-0000-4000-8000-000000000002' $$,
  $$ values ('denied'::text, 'denied'::text, null::timestamptz, 'running'::text) $$,
  'denying records the call as denied, and the run carries on without it');

-- ── pausing for the next request ──────────────────────────────────────────────────────────
select is(
  public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
    'e7000000-0000-4000-8000-000000000002',
    jsonb_build_object('status', 'paused', 'state', '{"messages": 5}'::jsonb,
      'passage_ids', jsonb_build_array(
        tests.chunk_id('Handbook', 2), tests.chunk_id('Secret', 0),
        tests.chunk_id('Handbook', 0), tests.chunk_id('Handbook', 1)))),
  'paused', 'a run pauses when its request runs short, with the passages it numbered');
select throws_ok(
  $$ select public.resume_agent_run('13131313-1313-4313-8313-131313131313',
       'd7000000-0000-4000-8000-000000000002',
       'e7000000-0000-4000-8000-000000000002', 'approve') $$,
  'P0001', 'nothing_to_decide', 'a paused run has nothing to decide');
insert into tests.resumed values
  ('continued', public.resume_agent_run('13131313-1313-4313-8313-131313131313',
                                        'd7000000-0000-4000-8000-000000000002',
                                        'e7000000-0000-4000-8000-000000000002'));
select results_eq(
  $$ select (p ->> 'n')::int, (p ->> 'chunk_id')::uuid, p ->> 'content', p ->> 'document_title'
     from tests.resumed, jsonb_array_elements(result -> 'passages') p
     where name = 'continued' order by 1 $$,
  $$ values (1, tests.chunk_id('Handbook', 2), 'The library opens at nine.'::text,
             'Handbook'::text),
            (3, tests.chunk_id('Handbook', 0), 'Late returns cost 50 rupees a day.', 'Handbook'),
            (4, tests.chunk_id('Handbook', 1), 'Members may bring two guests.', 'Handbook') $$,
  'continuing brings back the passages by number, only the owner''s: another''s leaves a gap');
select is(
  (select result #>> '{run,status}' from tests.resumed where name = 'continued'), 'running',
  'and carries the run on');

-- ── ending ────────────────────────────────────────────────────────────────────────────────
select is(
  public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
    'e7000000-0000-4000-8000-000000000002', '{"status": "succeeded", "state": {"kept": true}}',
    jsonb_build_array(tests.call(1, 'calculator', 'running'))),
  'succeeded', 'a run ends');
select results_eq(
  $$ select r.state is null, r.finished_at is not null, e.status
     from public.agent_runs r join public.tool_executions e on e.run_id = r.id and e.step = 1
     where r.id = 'e7000000-0000-4000-8000-000000000002' $$,
  $$ values (true, true, 'cancelled'::text) $$,
  'dropping its state, and cancelling the steps it left unfinished');
select is(
  public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
    'e7000000-0000-4000-8000-000000000002', '{"status": "running"}'),
  'succeeded', 'an ended run stays as it ended, which tells the Worker to stop');
select throws_ok(
  $$ select public.resume_agent_run('13131313-1313-4313-8313-131313131313',
       'd7000000-0000-4000-8000-000000000002',
       'e7000000-0000-4000-8000-000000000002') $$,
  'P0001', 'run_not_resumable', 'and never carries on');

-- ── an answer that stops ends its run ─────────────────────────────────────────────────────
select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000003',
  tests.started('d7000000-0000-4000-8000-000000000003', 'c', 'awaiting_approval'),
  jsonb_build_array(tests.call(0, 'save_memory', 'awaiting_approval',
    '{"action": "Save to your memory: “Has a cat”"}')));
select tests.act_as('13131313-1313-4313-8313-131313131313');
update public.messages set status = 'cancelled'
where id = tests.turn_id('c', 'assistant_message_id');
select tests.act_as_service();
select results_eq(
  $$ select r.status, r.error_code, e.status
     from public.agent_runs r join public.tool_executions e on e.run_id = r.id
     where r.id = 'e7000000-0000-4000-8000-000000000003' $$,
  $$ values ('cancelled'::text, 'stopped'::text, 'cancelled'::text) $$,
  'stopping an answer ends its run, and the call it waited on');

select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000004',
  tests.started('d7000000-0000-4000-8000-000000000004', 'd'));
select tests.act_as('13131313-1313-4313-8313-131313131313');
select public.begin_turn('d7000000-0000-4000-8000-000000000004',
                         tests.turn_id('d', 'assistant_message_id'), 'Never mind');
select tests.act_as_service();
select is(
  (select status from public.agent_runs where id = 'e7000000-0000-4000-8000-000000000004'),
  'cancelled', 'as does starting the next turn, which closes the answer');

select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000005',
  tests.started('d7000000-0000-4000-8000-000000000005', 'e'));
select public.finalize_turn('13131313-1313-4313-8313-131313131313',
                            tests.turn_id('e', 'assistant_message_id'), '', 'error');
select results_eq(
  $$ select status, error_code from public.agent_runs
     where id = 'e7000000-0000-4000-8000-000000000005' $$,
  $$ values ('failed'::text, 'answer_failed'::text) $$,
  'an answer that fails fails its run');

-- ── runs left behind ──────────────────────────────────────────────────────────────────────
select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000006',
  tests.started('d7000000-0000-4000-8000-000000000006', 'f'));
select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000007',
  tests.started('d7000000-0000-4000-8000-000000000007', 'g', 'awaiting_approval'),
  jsonb_build_array(tests.call(0, 'save_memory', 'awaiting_approval', '{"action": "Save it"}')));
select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000008',
  tests.started('d7000000-0000-4000-8000-000000000008', 'h'),
  jsonb_build_array(tests.call(0, 'calculator', 'succeeded')));
select public.agent_checkpoint('13131313-1313-4313-8313-131313131313',
  'e7000000-0000-4000-8000-000000000008', '{"status": "succeeded"}');

-- Back in time: a request that died two hours ago, a week's wait, a month-old run.
select tests.act_as_owner();
alter table public.agent_runs disable trigger set_updated_at;
update public.agent_runs set updated_at = now() - interval '2 hours'
where id = 'e7000000-0000-4000-8000-000000000006';
update public.agent_runs set updated_at = now() - interval '8 days'
where id = 'e7000000-0000-4000-8000-000000000007';
update public.agent_runs set finished_at = now() - interval '31 days'
where id = 'e7000000-0000-4000-8000-000000000008';
alter table public.agent_runs enable trigger set_updated_at;

select tests.act_as_service();
select is(
  public.agent_cleanup(), '{"ended": 2, "deleted": 1}'::jsonb,
  'the hourly cleanup ends the runs left behind, and deletes old ones');
select results_eq(
  $$ select r.status, r.error_code, m.status
     from public.agent_runs r join public.messages m on m.id = r.message_id
     where r.id in ('e7000000-0000-4000-8000-000000000006', 'e7000000-0000-4000-8000-000000000007')
     order by r.id $$,
  $$ values ('failed'::text, 'abandoned'::text, 'cancelled'::text),
            ('cancelled', 'abandoned', 'cancelled') $$,
  'a run a dead request left fails, one the user left is cancelled, and their answers close');
select is(
  (select count(*)::int from public.agent_runs
   where id = 'e7000000-0000-4000-8000-000000000008')
  + (select count(*)::int from public.tool_executions
     where run_id = 'e7000000-0000-4000-8000-000000000008'),
  0, 'a run that ended over 30 days ago goes, with its steps');

-- ── deleting a conversation ───────────────────────────────────────────────────────────────
select tests.act_as('13131313-1313-4313-8313-131313131313');
delete from public.conversations where id = 'd7000000-0000-4000-8000-000000000001';
select tests.act_as_service();
select is(
  (select count(*)::int from public.agent_runs
   where id = 'e7000000-0000-4000-8000-000000000001')
  + (select count(*)::int from public.tool_executions
     where run_id = 'e7000000-0000-4000-8000-000000000001'),
  0, 'deleting a conversation deletes its runs and their steps');

-- ── what a run may keep (Phase 10, TEST_REPORT §7) ────────────────────────────────────────
-- Each at its limit, then once past it. As text, {"x": "…"} is 9 characters and the value.
select tests.act_as_owner();
create function tests.padded(p_bytes integer) returns jsonb
language sql immutable as $$ select jsonb_build_object('x', repeat('a', p_bytes - 9)); $$;
create function tests.ids(p_count integer) returns jsonb
language sql volatile as $$
  select jsonb_agg(gen_random_uuid()) from generate_series(1, p_count);
$$;
grant execute on function tests.padded(integer), tests.ids(integer) to service_role;

select tests.act_as_service();
select lives_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    tests.started('d7000000-0000-4000-8000-000000000009', 'i')
      || jsonb_build_object('passage_ids', tests.ids(500), 'state', tests.padded(524288)),
    jsonb_build_array(tests.call(0, 'calculator', 'succeeded', jsonb_build_object(
      'input', tests.padded(16384), 'output', tests.padded(16384))))),
  'a run keeps 500 passages, 512 KB of state, and 16 KB of a tool''s input and output');
select results_eq(
  $$ select cardinality(r.passage_ids), octet_length(r.state::text),
            octet_length(e.input::text), octet_length(e.output::text)
     from public.agent_runs r join public.tool_executions e on e.run_id = r.id
     where r.id = 'e7000000-0000-4000-8000-000000000009' $$,
  $$ values (500, 524288, 16384, 16384) $$, 'all of it kept');
select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    jsonb_build_object('status', 'running', 'passage_ids', tests.ids(501))),
  '23514', null, 'but not 501 passages');
select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    jsonb_build_object('status', 'running', 'state', tests.padded(524289))),
  '23514', null, 'nor a byte more state');
select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    jsonb_build_object('status', 'running'),
    jsonb_build_array(tests.call(1, 'calculator', 'running', jsonb_build_object(
      'input', tests.padded(16385))))),
  '23514', null, 'nor a byte more of a tool''s input');
select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    jsonb_build_object('status', 'running'),
    jsonb_build_array(tests.call(1, 'calculator', 'succeeded', jsonb_build_object(
      'output', tests.padded(16385))))),
  '23514', null, 'or of its output');
select lives_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    jsonb_build_object('status', 'running'),
    (select jsonb_agg(tests.call(n, 'calculator', 'succeeded')) from generate_series(1, 50) n)),
  'a checkpoint carries up to 50 steps');
select throws_ok(
  format($$ select public.agent_checkpoint(%L, %L, %L, %L) $$,
    '13131313-1313-4313-8313-131313131313', 'e7000000-0000-4000-8000-000000000009',
    jsonb_build_object('status', 'running'),
    (select jsonb_agg(tests.call(n, 'calculator', 'succeeded')) from generate_series(51, 101) n)),
  '22023', 'invalid_checkpoint', 'and never 51');

-- ── the tools, as the code has them ───────────────────────────────────────────────────────
select results_eq(
  $$ select id, permission, requires_approval, enabled from public.tool_definitions order by id $$,
  $$ values ('add_to_knowledge_base'::text, 'consequential'::text, true, true),
            ('calculator', 'read_only', false, true),
            ('date_time', 'read_only', false, true),
            ('explain_code', 'read_only', false, true),
            ('query_csv', 'read_only', false, true),
            ('read_web_page', 'external_read', false, true),
            ('save_memory', 'consequential', true, true),
            ('search_documents', 'read_only', false, true),
            ('search_web', 'external_read', false, true),
            ('summarize_document', 'read_only', false, true) $$,
  'the tools mirror the code''s, and those that change things ask first');

select * from finish();
rollback;
