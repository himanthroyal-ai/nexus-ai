-- Changes to a person's privacy choices go in the audit log (Phase 10, task 7): who changed
-- what to what, once per change, readable by that person alone and changeable by nobody.
begin;
\ir _helpers.psql

select plan(12);

select tests.create_user('27272727-2727-4727-8727-272727272727', 'chooser@example.test');
select tests.create_user('28282828-2828-4828-8828-282828282828', 'other@example.test');


select tests.act_as('27272727-2727-4727-8727-272727272727');
update public.user_preferences set allow_training_providers = true;
select results_eq(
  $$ select action, metadata from public.audit_logs
     where actor_id = '27272727-2727-4727-8727-272727272727' and action like 'consent.%' $$,
  $$ values ('consent.training_providers', '{"allowed": true, "by": "self"}'::jsonb) $$,
  'opting in to training providers is recorded, as the person''s own change');

update public.user_preferences set theme = 'dark', custom_instructions = 'Be brief';
update public.user_preferences set allow_training_providers = true;
select is(
  (select count(*)::int from public.audit_logs where action like 'consent.%'),
  1, 'other settings, and setting a choice to what it already was, record nothing');

update public.user_preferences set memory_enabled = false, memory_auto_extract = false;
select results_eq(
  $$ select action, metadata->>'allowed' from public.audit_logs
     where action like 'consent.memory%' order by action $$,
  $$ values ('consent.memory', 'false'), ('consent.memory_auto_extract', 'false') $$,
  'two choices changed at once are two entries');

update public.user_preferences set allow_training_providers = false;
select is(
  (select metadata from public.audit_logs
   where action = 'consent.training_providers' order by id desc limit 1),
  '{"allowed": false, "by": "self"}'::jsonb, 'opting out again is recorded too');

select is(
  (select count(*)::int from public.audit_logs
   where action like 'consent.%' and target_type = 'user_preferences'
     and target_id = '27272727-2727-4727-8727-272727272727'),
  4, 'each entry names the person''s settings');

select throws_ok(
  $$ insert into public.audit_logs (actor_id, action) values (auth.uid(), 'consent.memory') $$,
  '42501', null, 'nobody can write an entry of their own');
select throws_ok(
  $$ update public.audit_logs set metadata = '{}' $$,
  '42501', null, 'nor change one');
select throws_ok(
  $$ delete from public.audit_logs $$,
  '42501', null, 'nor delete one');

-- Someone else neither changes these choices nor sees their record.
select tests.act_as('28282828-2828-4828-8828-282828282828');
update public.user_preferences set allow_training_providers = true
where user_id = '27272727-2727-4727-8727-272727272727';
select is(
  (select count(*)::int from public.audit_logs where action like 'consent.%'),
  0, 'another person sees no entry, and couldn''t change the choice');

update public.user_preferences set memory_enabled = false;
select is(
  (select count(*)::int from public.audit_logs where action like 'consent.%'),
  1, 'their own change is theirs to see');

select tests.act_as_service();
update public.user_preferences set allow_training_providers = true
where user_id = '27272727-2727-4727-8727-272727272727';

select tests.act_as_owner();
select is(
  (select metadata->>'by' from public.audit_logs
   where actor_id = '27272727-2727-4727-8727-272727272727'
     and action = 'consent.training_providers' order by id desc limit 1),
  'service', 'a change made by the server is recorded as one');
select is(
  (select count(*)::int from public.audit_logs
   where actor_id = '27272727-2727-4727-8727-272727272727' and action like 'consent.%'),
  5, 'and the change someone else tried made no entry');

select * from finish();
rollback;
