-- Downloading your data and deleting your account (Phase 9): the export holds the signed-in
-- person's rows and nobody else's, without embeddings or passages' text; deleting the account
-- removes every row of theirs and leaves others' alone; only the server records a deletion.
--   X = 19191919-…, Y = 29292929-…
begin;
\ir _helpers.psql

select plan(13);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('19191919-1919-4919-8919-191919191919', 'x@example.test',
  '{"full_name":"Xena"}');
select tests.create_user('29292929-2929-4929-8929-292929292929', 'y@example.test');

insert into public.conversations (id, owner_id, title) values
  ('c1900000-0000-4000-8000-000000000001', '19191919-1919-4919-8919-191919191919', 'X chat'),
  ('c2900000-0000-4000-8000-000000000001', '29292929-2929-4929-8929-292929292929', 'Y chat');
insert into public.messages (id, conversation_id, owner_id, parent_id, role, content) values
  ('c1900000-0000-4000-8000-000000000002', 'c1900000-0000-4000-8000-000000000001',
   '19191919-1919-4919-8919-191919191919', null, 'user', 'X asks about tea'),
  ('c1900000-0000-4000-8000-000000000003', 'c1900000-0000-4000-8000-000000000001',
   '19191919-1919-4919-8919-191919191919', 'c1900000-0000-4000-8000-000000000002', 'assistant',
   'Tea grows on hills'),
  ('c2900000-0000-4000-8000-000000000002', 'c2900000-0000-4000-8000-000000000001',
   '29292929-2929-4929-8929-292929292929', null, 'user', 'Y secret plans');
insert into public.message_feedback (message_id, owner_id, rating) values
  ('c1900000-0000-4000-8000-000000000003', '19191919-1919-4919-8919-191919191919', 1);
insert into public.memory_items (id, owner_id, kind, content, embedding) values
  ('c1900000-0000-4000-8000-000000000004', '19191919-1919-4919-8919-191919191919', 'fact',
   'X likes green tea', tests.unit(1)),
  ('c2900000-0000-4000-8000-000000000004', '29292929-2929-4929-8929-292929292929', 'fact',
   'Y likes coffee', tests.unit(2));
insert into public.documents (id, owner_id, title, filename, mime_type, size_bytes, sha256) values
  ('c1900000-0000-4000-8000-000000000005', '19191919-1919-4919-8919-191919191919', 'X notes',
   'x.txt', 'text/plain', 10, repeat('a', 64));
insert into public.document_chunks (id, document_id, owner_id, ordinal, content) values
  ('c1900000-0000-4000-8000-000000000006', 'c1900000-0000-4000-8000-000000000005',
   '19191919-1919-4919-8919-191919191919', 0, 'Passage text stays out');
insert into public.knowledge_bases (id, owner_id, name) values
  ('c1900000-0000-4000-8000-000000000007', '19191919-1919-4919-8919-191919191919', 'X shelf');
insert into public.knowledge_base_documents (knowledge_base_id, document_id, owner_id) values
  ('c1900000-0000-4000-8000-000000000007', 'c1900000-0000-4000-8000-000000000005',
   '19191919-1919-4919-8919-191919191919');
insert into public.message_citations (message_id, owner_id, ordinal, source_type, chunk_id, quote)
values ('c1900000-0000-4000-8000-000000000003', '19191919-1919-4919-8919-191919191919', 1,
        'chunk', 'c1900000-0000-4000-8000-000000000006', 'hills');
insert into public.agent_runs (id, owner_id, conversation_id, message_id, goal) values
  ('c1900000-0000-4000-8000-000000000008', '19191919-1919-4919-8919-191919191919',
   'c1900000-0000-4000-8000-000000000001', 'c1900000-0000-4000-8000-000000000003', 'Add tea');
insert into public.tool_executions (run_id, owner_id, tool_id, step) values
  ('c1900000-0000-4000-8000-000000000008', '19191919-1919-4919-8919-191919191919',
   'calculator', 0);
insert into public.user_daily_usage (user_id, day, messages) values
  ('19191919-1919-4919-8919-191919191919', current_date, 2);
insert into public.audit_logs (actor_id, action, target_id) values
  ('19191919-1919-4919-8919-191919191919', 'memory.delete', 'c19-memory');
insert into storage.objects (bucket_id, name, owner_id) values
  ('documents', '19191919-1919-4919-8919-191919191919/c1900000/x.txt',
   '19191919-1919-4919-8919-191919191919'),
  ('attachments', '19191919-1919-4919-8919-191919191919/c1900000/photo.png',
   '19191919-1919-4919-8919-191919191919'),
  ('documents', '29292929-2929-4929-8929-292929292929/c2900000/y.txt',
   '29292929-2929-4929-8929-292929292929');

-- ── the export ────────────────────────────────────────────────────────────────────────────
select tests.act_as_anon();
select throws_ok('select public.export_my_data()', '42501', null,
  'nobody can export without signing in');

select tests.act_as('19191919-1919-4919-8919-191919191919');
create temp table export on commit drop as select public.export_my_data() as data;
grant select on export to authenticated, service_role;

select results_eq(
  $$select data ->> 'format', (data ->> 'version')::int, data ->> 'account_id' from export$$,
  $$values ('nexus-export'::text, 1, '19191919-1919-4919-8919-191919191919'::text)$$,
  'the export says what it is and whose');
select results_eq(
  $$select jsonb_array_length(data -> 'conversations'), jsonb_array_length(data -> 'messages'),
           jsonb_array_length(data -> 'memories'), jsonb_array_length(data -> 'documents'),
           jsonb_array_length(data -> 'message_feedback'), jsonb_array_length(data -> 'citations'),
           jsonb_array_length(data -> 'tasks'), jsonb_array_length(data -> 'daily_usage'),
           jsonb_array_length(data -> 'security_log')
    from export$$,
  $$values (1, 2, 1, 1, 1, 1, 1, 1, 1)$$,
  'it holds each kind of the person''s data');
select results_eq(
  $$select data #>> '{messages,0,content}', data #>> '{memories,0,content}',
           data #>> '{knowledge_bases,0,document_ids,0}', data #>> '{profile,display_name}',
           data #>> '{preferences,preferred_language}',
           jsonb_array_length(data #> '{tasks,0,steps}')
    from export$$,
  $$values ('X asks about tea'::text, 'X likes green tea'::text,
            'c1900000-0000-4000-8000-000000000005'::text, 'Xena'::text, 'und'::text, 1)$$,
  'with their words, choices and links between them');
select ok(
  (select position('Y secret plans' in data::text) = 0 and position('Y likes coffee' in data::text) = 0
     and position('29292929-2929-4929-8929-292929292929' in data::text) = 0
   from export),
  'and nothing of anyone else''s');
select ok(
  (select position('Passage text stays out' in data::text) = 0
     and position('"embedding' in data::text) = 0 and position('"fts' in data::text) = 0
     and position('owner_id' in data::text) = 0
   from export),
  'without passages'' text, embeddings or search indexes');

-- ── deleting an account ───────────────────────────────────────────────────────────────────
select throws_ok(
  $$select public.account_deleted('19191919-1919-4919-8919-191919191919')$$,
  '42501', null, 'a person cannot record a deletion themselves');

select tests.act_as_service();
select throws_ok(
  $$select public.account_deleted('19191919-1919-4919-8919-191919191919')$$,
  'P0001', 'account still exists', 'nor can the server, for an account that still exists');

-- The Worker deletes the auth user with the secret key (the Auth admin API); its rows cascade.
select tests.act_as_owner();
delete from auth.users where id = '19191919-1919-4919-8919-191919191919';

select is(
  (select (select count(*) from public.profiles where id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.user_preferences
           where user_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.conversations
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.messages
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.message_feedback
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.message_citations
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.memory_items
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.documents
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.document_chunks
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.knowledge_bases
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.knowledge_base_documents
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.agent_runs
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.tool_executions
           where owner_id = '19191919-1919-4919-8919-191919191919')
        + (select count(*) from public.user_daily_usage
           where user_id = '19191919-1919-4919-8919-191919191919')),
  0::bigint, 'deleting the account removes every row of the person''s');
select results_eq(
  $$select (select count(*) from public.messages
            where owner_id = '29292929-2929-4929-8929-292929292929'),
           (select count(*) from public.memory_items
            where owner_id = '29292929-2929-4929-8929-292929292929')$$,
  $$values (1::bigint, 1::bigint)$$,
  'and leaves everyone else''s');
select is(
  (select count(*) from public.audit_logs
   where target_id = 'c19-memory' and actor_id is null),
  1::bigint, 'their audit records stay, without them');

select tests.act_as_service();
select is(
  public.account_deleted('19191919-1919-4919-8919-191919191919'),
  jsonb_build_object(
    'documents', jsonb_build_array('19191919-1919-4919-8919-191919191919/c1900000/x.txt'),
    'attachments', jsonb_build_array('19191919-1919-4919-8919-191919191919/c1900000/photo.png')),
  'the server gets the account''s files to delete, and only theirs');
select tests.act_as_owner();
select results_eq(
  $$select actor_id, target_type, target_id from public.audit_logs
    where action = 'account.delete' and target_id = '19191919-1919-4919-8919-191919191919'$$,
  $$values (null::uuid, 'user'::text, '19191919-1919-4919-8919-191919191919'::text)$$,
  'and the deletion is recorded');

select * from finish();
rollback;
