-- What a signed-in person can write straight through the Data API (Phase 10, task 10):
-- messages a day, a user message's length, and memories in all. The server's key is not held
-- to these; one person's count doesn't touch another's.
--   W = 27272727-…, X = 28282828-…
begin;
\ir _helpers.psql

select plan(16);

select tests.create_user('27272727-2727-4727-8727-272727272727', 'writer@example.test');
select tests.create_user('28282828-2828-4828-8828-282828282828', 'other@example.test');
insert into public.conversations (id, owner_id, title) values
  ('c2700000-0000-4000-8000-000000000001', '27272727-2727-4727-8727-272727272727', 'W'),
  ('c2800000-0000-4000-8000-000000000001', '28282828-2828-4828-8828-282828282828', 'X');

-- Yesterday's messages don't count: 300 of them.
insert into public.messages (conversation_id, owner_id, role, content, created_at)
select 'c2700000-0000-4000-8000-000000000001', '27272727-2727-4727-8727-272727272727', 'user',
       'yesterday ' || n, now() - interval '1 day' - interval '1 hour'
from generate_series(1, 300) as n;
-- Today: 99 user messages.
insert into public.messages (conversation_id, owner_id, role, content)
select 'c2700000-0000-4000-8000-000000000001', '27272727-2727-4727-8727-272727272727', 'user',
       'today ' || n
from generate_series(1, 99) as n;

-- ── user messages a day ───────────────────────────────────────────────────────────────────
select tests.act_as('27272727-2727-4727-8727-272727272727');
select lives_ok(
  $$ insert into public.messages (conversation_id, role, content)
     values ('c2700000-0000-4000-8000-000000000001', 'user', 'the 100th today') $$,
  'the 100th user message of the day is allowed, yesterday''s not counting');
select throws_ok(
  $$ insert into public.messages (conversation_id, role, content)
     values ('c2700000-0000-4000-8000-000000000001', 'user', 'one more') $$,
  'P0001', 'message_write_limit_reached', 'the 101st is refused');
select lives_ok(
  $$ insert into public.messages (conversation_id, role, status)
     values ('c2700000-0000-4000-8000-000000000001', 'assistant', 'pending') $$,
  'an answer to fill in is still allowed');

select tests.act_as('28282828-2828-4828-8828-282828282828');
select lives_ok(
  $$ insert into public.messages (conversation_id, role, content)
     values ('c2800000-0000-4000-8000-000000000001', 'user', 'mine') $$,
  'someone else can still write');

-- ── messages a day in all ─────────────────────────────────────────────────────────────────
select tests.act_as_owner();
insert into public.messages (conversation_id, owner_id, role, content)
select 'c2700000-0000-4000-8000-000000000001', '27272727-2727-4727-8727-272727272727',
       'assistant', 'answer ' || n
from generate_series(1, 398) as n;
select tests.act_as('27272727-2727-4727-8727-272727272727');
select lives_ok(
  $$ insert into public.messages (conversation_id, role, status)
     values ('c2700000-0000-4000-8000-000000000001', 'assistant', 'pending') $$,
  'the 500th message of the day is allowed');
select throws_ok(
  $$ insert into public.messages (conversation_id, role, status)
     values ('c2700000-0000-4000-8000-000000000001', 'assistant', 'pending') $$,
  'P0001', 'message_write_limit_reached', 'the 501st is refused, answers or not');

select tests.act_as_service();
select lives_ok(
  $$ insert into public.messages (conversation_id, owner_id, role, content)
     values ('c2700000-0000-4000-8000-000000000001', '27272727-2727-4727-8727-272727272727',
             'user', 'by the server') $$,
  'the server''s key is not held to it');

-- ── a user message's length ───────────────────────────────────────────────────────────────
select tests.act_as('28282828-2828-4828-8828-282828282828');
select lives_ok(
  format($$ insert into public.messages (conversation_id, role, content)
            values ('c2800000-0000-4000-8000-000000000001', 'user', %L) $$, repeat('x', 32000)),
  'a user message of 32,000 characters is allowed');
select throws_ok(
  format($$ insert into public.messages (conversation_id, role, content)
            values ('c2800000-0000-4000-8000-000000000001', 'user', %L) $$, repeat('x', 32001)),
  '23514', null, 'one of 32,001 is refused, as the API refuses it');
select tests.act_as_service();
select throws_ok(
  format($$ insert into public.messages (conversation_id, owner_id, role, content)
            values ('c2800000-0000-4000-8000-000000000001',
                    '28282828-2828-4828-8828-282828282828', 'user', %L) $$, repeat('x', 32001)),
  '23514', null, 'by the server''s key too');
select lives_ok(
  format($$ insert into public.messages (conversation_id, owner_id, role, content)
            values ('c2800000-0000-4000-8000-000000000001',
                    '28282828-2828-4828-8828-282828282828', 'assistant', %L) $$,
         repeat('x', 32001)),
  'an answer may be longer');

-- ── memories in all ───────────────────────────────────────────────────────────────────────
-- 499 rows, 100 of them replaced by another.
select tests.act_as_owner();
insert into public.memory_items (id, owner_id, kind, content)
values ('a2700000-0000-4000-8000-000000000001', '27272727-2727-4727-8727-272727272727', 'fact',
        'The current one');
insert into public.memory_items (owner_id, kind, content, superseded_by)
select '27272727-2727-4727-8727-272727272727', 'fact', 'Old ' || n,
       case when n <= 100 then 'a2700000-0000-4000-8000-000000000001'::uuid end
from generate_series(1, 498) as n;

select tests.act_as('27272727-2727-4727-8727-272727272727');
select lives_ok(
  $$ insert into public.memory_items (kind, content) values ('fact', 'The 500th') $$,
  'the 500th memory is allowed');
select throws_ok(
  $$ insert into public.memory_items (kind, content) values ('fact', 'One more') $$,
  'P0001', 'memory_limit_reached', 'the 501st is refused, replaced ones counting');

select tests.act_as('28282828-2828-4828-8828-282828282828');
select lives_ok(
  $$ insert into public.memory_items (kind, content) values ('fact', 'Mine') $$,
  'someone else can still add one');

select tests.act_as('27272727-2727-4727-8727-272727272727');
delete from public.memory_items where content = 'Old 200';
select lives_ok(
  $$ insert into public.memory_items (kind, content) values ('fact', 'After forgetting one') $$,
  'forgetting one makes room');

select tests.act_as_service();
select lives_ok(
  $$ insert into public.memory_items (owner_id, kind, content)
     values ('27272727-2727-4727-8727-272727272727', 'fact', 'Saved by the server') $$,
  'the server''s key, which saves memories within its own 500, is not held to it');

select * from finish();
rollback;
