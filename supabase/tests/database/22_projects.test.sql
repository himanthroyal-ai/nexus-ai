-- Projects (Phase 9): up to 50 per person; a chat goes only into its owner's own project; and
-- deleting a project keeps its chats and knowledge bases, which go back to Personal. Who may
-- see or change a project is in 01_isolation.
--   M = 25252525-…, N = 26262626-…
begin;
\ir _helpers.psql

select plan(11);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('25252525-2525-4525-8525-252525252525', 'm@example.test');
select tests.create_user('26262626-2626-4626-8626-262626262626', 'n@example.test');

select tests.act_as('26262626-2626-4626-8626-262626262626');
insert into public.projects (id, name) values ('b0000000-0000-4000-8000-0000000000b1', 'N''s');

select tests.act_as('25252525-2525-4525-8525-252525252525');
insert into public.projects (id, name) values ('a0000000-0000-4000-8000-0000000000a1', 'Garden');
insert into public.conversations (id, title, project_id) values
  ('c0000000-0000-4000-8000-0000000000c1', 'Tomatoes', 'a0000000-0000-4000-8000-0000000000a1'),
  ('c0000000-0000-4000-8000-0000000000c2', 'Loose', null);
insert into public.knowledge_bases (id, name, project_id) values
  ('d0000000-0000-4000-8000-0000000000d1', 'Seeds', 'a0000000-0000-4000-8000-0000000000a1');

-- ── moving chats ──────────────────────────────────────────────────────────────────────────
select lives_ok(
  $$ update public.conversations set project_id = 'a0000000-0000-4000-8000-0000000000a1'
     where id = 'c0000000-0000-4000-8000-0000000000c2' $$,
  'a chat moves into its owner''s project');
select lives_ok(
  $$ update public.conversations set project_id = null
     where id = 'c0000000-0000-4000-8000-0000000000c2' $$,
  'and back out, to Personal');
select throws_ok(
  $$ update public.conversations set project_id = 'b0000000-0000-4000-8000-0000000000b1'
     where id = 'c0000000-0000-4000-8000-0000000000c2' $$,
  '23503', null, 'but never into someone else''s');
select throws_ok(
  $$ insert into public.conversations (title, project_id)
     values ('Sneaky', 'b0000000-0000-4000-8000-0000000000b1') $$,
  '23503', null, 'nor is a new chat made in it');

-- ── deleting a project ────────────────────────────────────────────────────────────────────
delete from public.projects where id = 'a0000000-0000-4000-8000-0000000000a1';
select is((select count(*)::int from public.projects), 0, 'the project is gone');
select is(
  (select project_id from public.conversations where id = 'c0000000-0000-4000-8000-0000000000c1'),
  null, 'its chat stays, in Personal');
select is((select count(*)::int from public.conversations), 2, 'no chat was deleted with it');
select is(
  (select project_id from public.knowledge_bases where id = 'd0000000-0000-4000-8000-0000000000d1'),
  null, 'its knowledge base stays too');

-- ── the limit ─────────────────────────────────────────────────────────────────────────────
insert into public.projects (name) select 'Project ' || n from generate_series(1, 50) n;
select is((select count(*)::int from public.projects), 50, 'a person may make 50 projects');
select throws_ok(
  $$ insert into public.projects (name) values ('One more') $$,
  'P0001', 'project_limit_reached', 'but no more');
select tests.act_as('26262626-2626-4626-8626-262626262626');
select lives_ok(
  $$ insert into public.projects (name) values ('Mine') $$,
  'the limit is each person''s own');

select * from finish();
rollback;
