-- The memory engine (Phase 5): looked up with the turn, saved by the server, used by answers,
-- and never seen by another user.
--   M = 99999999-…, N = abababab-…; conversations cm…, cn…
begin;
\ir _helpers.psql

select plan(39);

-- One item for save_memories.
create function tests.memory(
  p_action text, p_kind text, p_content text, p_vector extensions.halfvec,
  p_importance real default 0.6, p_target uuid default null
)
returns jsonb
language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'action', p_action, 'target_id', p_target, 'kind', p_kind, 'content', p_content,
    'importance', p_importance, 'confidence', 0.9, 'embedding', p_vector::text));
$$;

-- save_memories for M from the first turn of conversation cm…01.
create function tests.save_for_m(p_memories jsonb) returns jsonb
language sql as $$
  select public.save_memories(
    '99999999-9999-4999-8999-999999999999', 'cf200000-0000-4000-8000-000000000001',
    tests.turn_id('m1', 'user_message_id'), 'test-embedding@512', p_memories);
$$;

create function tests.memory_id(p_content text) returns uuid
language sql stable as $$
  select id from public.memory_items where content = p_content;
$$;

grant execute on function tests.memory_id(text),
  tests.memory(text, text, text, extensions.halfvec, real, uuid), tests.save_for_m(jsonb)
  to authenticated, service_role;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('99999999-9999-4999-8999-999999999999', 'm@example.test');
select tests.create_user('abababab-abab-4bab-8bab-abababababab', 'n@example.test');
select tests.act_as_service();
select public.complete_onboarding('99999999-9999-4999-8999-999999999999', '2026-12-01');
select public.complete_onboarding('abababab-abab-4bab-8bab-abababababab', '2026-12-01');

select tests.act_as('99999999-9999-4999-8999-999999999999');
insert into public.conversations (id) values ('cf200000-0000-4000-8000-000000000001');
insert into tests.turns
values ('m1', public.begin_turn('cf200000-0000-4000-8000-000000000001', null, 'Hello'));

select tests.act_as('abababab-abab-4bab-8bab-abababababab');
insert into public.conversations (id) values ('cf200000-0000-4000-8000-000000000002');

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  has_function_privilege('authenticated',
    'public.match_memories(extensions.halfvec, text, integer)', 'execute')
  and not has_function_privilege('anon',
    'public.match_memories(extensions.halfvec, text, integer)', 'execute')
  and not bool_or(has_function_privilege(r, f, 'execute')),
  'users look up their memories; only the server saves, purges and forgets them')
from unnest(array['anon', 'authenticated']) as r,
     unnest(array['public.save_memories(uuid, uuid, uuid, text, jsonb, real, boolean)',
                  'public.purge_expired_memories()',
                  'public.forget_memories(uuid, uuid)']) as f;

-- ── saving, and isolation ─────────────────────────────────────────────────────────────────
select tests.act_as_service();
select is(
  tests.save_for_m(jsonb_build_array(
    tests.memory('add', 'preference', 'Prefers concise answers', tests.unit(1)),
    tests.memory('add', 'fact', 'Has a dog named Bruno', tests.unit(2)))),
  '{"added": 2, "reinforced": 0, "superseded": 0, "refused": []}'::jsonb,
  'the server saves new memories');
select is(
  public.save_memories('abababab-abab-4bab-8bab-abababababab', null, null, 'test-embedding@512',
    jsonb_build_array(tests.memory('add', 'fact', 'Lives in Goa', tests.unit(1)))) -> 'added',
  '1'::jsonb, 'another user keeps their own, even with the same vector');

select tests.act_as('99999999-9999-4999-8999-999999999999');
select results_eq(
  $$ select m ->> 'content', round((m ->> 'similarity')::numeric, 2)
     from jsonb_array_elements(
       public.match_memories(tests.unit(1), 'test-embedding@512')) as m $$,
  $$ values ('Prefers concise answers', 1.00), ('Has a dog named Bruno', 0.00) $$,
  'a user finds only their own memories, nearest first');
select is(
  public.match_memories(tests.unit(1), 'another-model@512'), '[]'::jsonb,
  'vectors of another embedding model are never compared');
select is(
  public.begin_turn('cf200000-0000-4000-8000-000000000001', null, 'Tell me about my pet', null,
                    tests.unit(2), 'test-embedding@512') -> 'memories' -> 0 ->> 'content',
  'Has a dog named Bruno', 'begin_turn returns the memories nearest the message');
select is(
  public.begin_turn('cf200000-0000-4000-8000-000000000001', null, 'Hi again') -> 'memories',
  '[]'::jsonb, 'without an embedding, begin_turn looks nothing up');

select tests.act_as('abababab-abab-4bab-8bab-abababababab');
select results_eq(
  $$ select content from public.memory_items $$, $$ values ('Lives in Goa') $$,
  'another user reads only their own memories');
update public.memory_items set content = 'Hacked' where content = 'Prefers concise answers';
delete from public.memory_items where content = 'Has a dog named Bruno';
select tests.act_as_owner();
select is(
  (select count(*)::int from public.memory_items
   where content in ('Prefers concise answers', 'Has a dog named Bruno')),
  2, 'nor change or delete anyone else''s');

select tests.act_as_service();
select is(
  public.save_memories('abababab-abab-4bab-8bab-abababababab', null, null, 'test-embedding@512',
    jsonb_build_array(tests.memory('update', 'fact', 'Hacked', tests.unit(9), 0.6,
                                   tests.memory_id('Prefers concise answers')))) -> 'refused',
  '["unknown_target"]'::jsonb, 'a user''s memory can''t be replaced in someone else''s name');
select throws_ok(
  $$ select public.save_memories('abababab-abab-4bab-8bab-abababababab',
       'cf200000-0000-4000-8000-000000000001', null, 'test-embedding@512',
       jsonb_build_array(tests.memory('add', 'fact', 'Stolen source', tests.unit(9)))) $$,
  '23503', null, 'nor saved with someone else''s conversation as its source');

-- ── duplicates, contradictions and expiry ─────────────────────────────────────────────────
select is(
  tests.save_for_m(jsonb_build_array(
    tests.memory('add', 'preference', 'prefers CONCISE answers', tests.unit(5)),
    tests.memory('add', 'preference', 'Likes short answers', tests.unit(1, 3, 0.1), 0.9))),
  '{"added": 0, "reinforced": 2, "superseded": 0, "refused": []}'::jsonb,
  'the same memory again, by its text or its vector, reinforces the one there');
select results_eq(
  $$ select content, importance from public.memory_items
     where owner_id = '99999999-9999-4999-8999-999999999999' order by content $$,
  $$ values ('Has a dog named Bruno', 0.6::real), ('Prefers concise answers', 0.9::real) $$,
  'and raises its importance, without a copy');
select is(
  tests.save_for_m(jsonb_build_array(
    tests.memory('add', 'fact', 'Has a cat named Bruno', tests.unit(2, 7, 0.3)))) -> 'added',
  '1'::jsonb, 'a memory merely alike is kept apart: similarity can''t tell a contradiction');
select tests.act_as_owner();
delete from public.memory_items where content = 'Has a cat named Bruno';
select tests.act_as_service();

select is(
  tests.save_for_m(jsonb_build_array(
    tests.memory('update', 'fact', 'Has two dogs, Bruno and Max', tests.unit(2), 0.7,
                 tests.memory_id('Has a dog named Bruno')))) -> 'superseded',
  '1'::jsonb, 'a contradiction replaces the memory');
select ok(
  (select superseded_by = tests.memory_id('Has two dogs, Bruno and Max')
          and expires_at between now() + interval '89 days' and now() + interval '91 days'
   from public.memory_items where content = 'Has a dog named Bruno'),
  'the old version is kept as history for 90 days');

select tests.save_for_m(jsonb_build_array(
  tests.memory('add', 'episodic', 'Is moving to Berlin in March 2027', tests.unit(4))));
select ok(
  (select expires_at between now() + interval '89 days' and now() + interval '91 days'
   from public.memory_items where content = 'Is moving to Berlin in March 2027'),
  'an episodic memory lives 90 days; others don''t expire');

select tests.act_as('99999999-9999-4999-8999-999999999999');
select results_eq(
  $$ select m ->> 'content', (m ->> 'standing')::boolean from jsonb_array_elements(
       public.match_memories(tests.unit(2), 'test-embedding@512', 1)) as m $$,
  $$ values ('Has two dogs, Bruno and Max', false), ('Prefers concise answers', true) $$,
  'a replaced memory is never looked up, and a standing preference always is');

-- ── the memory switches, and the limit ────────────────────────────────────────────────────
update public.user_preferences set memory_auto_extract = false;
select tests.act_as_service();
select is(
  tests.save_for_m(jsonb_build_array(tests.memory('add', 'fact', 'Plays chess', tests.unit(6)))),
  '{"added": 0, "reinforced": 0, "superseded": 0, "refused": ["memory_off"]}'::jsonb,
  'nothing is saved while automatic remembering is off');
select tests.act_as('99999999-9999-4999-8999-999999999999');
update public.user_preferences set memory_auto_extract = true, memory_enabled = false;
select is(
  public.match_memories(tests.unit(1), 'test-embedding@512'), '[]'::jsonb,
  'nothing is looked up while memory is off');
update public.user_preferences set memory_enabled = true;

select tests.act_as_owner();
insert into public.memory_items (owner_id, kind, content)
select '99999999-9999-4999-8999-999999999999', 'fact', 'Filler ' || i
from generate_series(1, 497) as i;
select tests.act_as_service();
select is(
  tests.save_for_m(jsonb_build_array(tests.memory('add', 'fact', 'Plays chess', tests.unit(6))))
    -> 'refused',
  '["limit"]'::jsonb, 'no new memory once a user keeps 500');
select tests.act_as_owner();
delete from public.memory_items where content like 'Filler %';

-- ── answers record the memories they used ─────────────────────────────────────────────────
-- A new turn: beginning one closes any answer still open, by design.
select tests.act_as('99999999-9999-4999-8999-999999999999');
insert into tests.turns
values ('m2', public.begin_turn('cf200000-0000-4000-8000-000000000001', null, 'Use them'));
select tests.act_as_service();
select lives_ok(
  format($$ select public.finalize_turn(%L, %L, 'An answer', 'complete', %L) $$,
         '99999999-9999-4999-8999-999999999999', tests.turn_id('m2', 'assistant_message_id'),
         jsonb_build_array(
           jsonb_build_object('source_type', 'memory', 'ordinal', 101, 'quote', 'leaked text',
                              'memory_id', tests.memory_id('Prefers concise answers')),
           jsonb_build_object('source_type', 'memory', 'ordinal', 102,
                              'memory_id', gen_random_uuid()))),
  'an answer saves even when a memory it used was deleted meanwhile');
select results_eq(
  $$ select ordinal, memory_id, quote from public.message_citations
     where message_id = tests.turn_id('m2', 'assistant_message_id') $$,
  $$ values (101::smallint, tests.memory_id('Prefers concise answers'), null::text) $$,
  'it records the memories that still exist, without their text');
select results_eq(
  $$ select access_count, last_accessed_at is not null from public.memory_items
     where content = 'Prefers concise answers' $$,
  $$ values (1, true) $$, 'and counts their use');
select throws_ok(
  format($$ insert into public.message_citations
              (message_id, owner_id, ordinal, source_type, memory_id, quote)
            values (%L, %L, 103, 'memory', %L, 'copy') $$,
         tests.turn_id('m2', 'assistant_message_id'), '99999999-9999-4999-8999-999999999999',
         tests.memory_id('Prefers concise answers')),
  '23514', null, 'a memory citation can never hold the memory''s text');

-- ── forgetting ────────────────────────────────────────────────────────────────────────────
select tests.act_as('99999999-9999-4999-8999-999999999999');
delete from public.memory_items where content = 'Has two dogs, Bruno and Max';
delete from public.memory_items where content = 'Prefers concise answers';
select tests.act_as_owner();
select is(
  (select count(*)::int from public.memory_items where content like '%Bruno%'), 0,
  'forgetting a memory forgets the versions it replaced');
select is(
  (select memory_id from public.message_citations
   where message_id = tests.turn_id('m2', 'assistant_message_id')),
  null, 'and an answer that used it keeps no link to it');

-- ── the hourly purge ──────────────────────────────────────────────────────────────────────
update public.memory_items set expires_at = now() - interval '1 day'
where content = 'Is moving to Berlin in March 2027';
select tests.act_as_service();
select is(public.purge_expired_memories(), 1, 'the purge deletes expired memories');
select tests.act_as_owner();
select results_eq(
  $$ select content from public.memory_items
     where owner_id in ('99999999-9999-4999-8999-999999999999',
                        'abababab-abab-4bab-8bab-abababababab') $$,
  $$ values ('Lives in Goa') $$, 'and nothing else');

-- ── the memory manager forgets ────────────────────────────────────────────────────────────
select tests.act_as_service();
select public.save_memories(
  'abababab-abab-4bab-8bab-abababababab', null, null, 'test-embedding@512',
  jsonb_build_array(tests.memory('add', 'fact', 'Plays chess', tests.unit(6))));
select public.save_memories(
  'abababab-abab-4bab-8bab-abababababab', null, null, 'test-embedding@512',
  jsonb_build_array(tests.memory('update', 'fact', 'Lives in Pune', tests.unit(1), 0.6,
                                 tests.memory_id('Lives in Goa'))));
select tests.memory_id('Plays chess') as chess_id \gset

select is(
  public.forget_memories('abababab-abab-4bab-8bab-abababababab', :'chess_id'), 1,
  'the server forgets one memory');
select results_eq(
  $$ select action, target_type, target_id, metadata from public.audit_logs
     where actor_id = 'abababab-abab-4bab-8bab-abababababab' and action like 'memory.%' $$,
  format($$ values ('memory.delete'::text, 'memory'::text, %L::text, '{"count": 1}'::jsonb) $$,
         :'chess_id'),
  'and records it in the audit log: how many, never what');
select is(
  public.forget_memories('99999999-9999-4999-8999-999999999999', tests.memory_id('Lives in Pune')),
  0, 'nobody forgets someone else''s memory');
select ok(tests.memory_id('Lives in Pune') is not null, 'which stays');

select is(
  public.forget_memories('abababab-abab-4bab-8bab-abababababab'), 2,
  'forgetting everything takes a memory and the version it replaced in one go');
select is(
  (select metadata from public.audit_logs
   where actor_id = 'abababab-abab-4bab-8bab-abababababab' and action = 'memory.delete_all'),
  '{"count": 2}'::jsonb, 'and is recorded too');
select is(
  (select count(*)::int from public.memory_items
   where owner_id = 'abababab-abab-4bab-8bab-abababababab'),
  0, 'leaving nothing behind');

-- ── what one turn may save (Phase 10, TEST_REPORT §7) ──────────────────────────────────────
select tests.act_as_service();
select lives_ok(
  $$ select public.save_memories('abababab-abab-4bab-8bab-abababababab', null, null,
       'test-embedding@512', jsonb_build_array(
         tests.memory('add', 'fact', 'Limit one', tests.unit(11)),
         tests.memory('add', 'fact', 'Limit two', tests.unit(12)),
         tests.memory('add', 'fact', 'Limit three', tests.unit(13)))) $$,
  'one turn saves up to three memories');
select throws_ok(
  $$ select public.save_memories('abababab-abab-4bab-8bab-abababababab', null, null,
       'test-embedding@512', jsonb_build_array(
         tests.memory('add', 'fact', 'Past one', tests.unit(14)),
         tests.memory('add', 'fact', 'Past two', tests.unit(15)),
         tests.memory('add', 'fact', 'Past three', tests.unit(16)),
         tests.memory('add', 'fact', 'Past four', tests.unit(17)))) $$,
  '22023', 'invalid_memories', 'and never four');
select throws_ok(
  $$ select public.save_memories('abababab-abab-4bab-8bab-abababababab', null, null,
       'test-embedding@512', tests.memory('add', 'fact', 'Not a list', tests.unit(18))) $$,
  '22023', 'invalid_memories', 'nor anything but a list');

select * from finish();
rollback;
