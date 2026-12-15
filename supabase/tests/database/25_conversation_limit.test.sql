-- Up to 5,000 conversations per person (Phase 10, task 3): archived ones count, deleted ones
-- don't, and one person's count doesn't touch another's.
begin;
\ir _helpers.psql

select plan(6);

select tests.create_user('25252525-2525-4525-8525-252525252525', 'many@example.test');
select tests.create_user('26262626-2626-4626-8626-262626262626', 'few@example.test');

-- 4,999 conversations, one of them archived.
insert into public.conversations (owner_id, title, archived_at)
select '25252525-2525-4525-8525-252525252525', 'chat ' || n,
       case when n = 1 then now() end
from generate_series(1, 4999) as n;

select tests.act_as('25252525-2525-4525-8525-252525252525');
select lives_ok(
  $$ insert into public.conversations (title) values ('the 5,000th') $$,
  'the 5,000th conversation is allowed');
select throws_ok(
  $$ insert into public.conversations (title) values ('one more') $$,
  'P0001', 'conversation_limit_reached', 'the 5,001st is refused, archived ones counting');

select tests.act_as('26262626-2626-4626-8626-262626262626');
select lives_ok(
  $$ insert into public.conversations (title) values ('mine') $$,
  'someone else can still start one');

select tests.act_as('25252525-2525-4525-8525-252525252525');
delete from public.conversations where title = 'chat 2';
select lives_ok(
  $$ insert into public.conversations (title) values ('after deleting one') $$,
  'deleting one makes room for a new one');

select tests.act_as_service();
select throws_ok(
  $$ insert into public.conversations (owner_id, title)
     values ('25252525-2525-4525-8525-252525252525', 'by the server') $$,
  'P0001', 'conversation_limit_reached', 'the secret key is held to it too');

select tests.act_as_owner();
select is(
  (select count(*)::int from public.conversations
   where owner_id = '25252525-2525-4525-8525-252525252525'),
  5000, 'so the count stays at 5,000');

select * from finish();
rollback;
