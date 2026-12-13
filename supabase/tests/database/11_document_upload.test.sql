-- Uploading documents (Phase 6): deleting through the server, the hourly cleanup of abandoned
-- uploads and orphaned files, one batch of passages at a time, and the cap on knowledge bases.
--   U = 12121212-…, V = 34343434-…
begin;
\ir _helpers.psql

select plan(28);

-- A started document of U's, named after its title (a text file of 1,000 bytes, 1 passage).
create function tests.start(p_title text) returns uuid
language sql as $$
  select (public.create_document(
    '12121212-1212-4212-8212-121212121212', p_title, p_title || '.txt', 'text/plain', 1000,
    encode(sha256(convert_to(p_title, 'UTF8')), 'hex'), 'test 1', null, null, 'english', 1, 10)
    -> 'document' ->> 'id')::uuid;
$$;

create function tests.path(p_title text) returns text
language sql stable as $$
  select storage_path from public.documents where title = p_title;
$$;

-- A passage of a document of U's, saved.
create function tests.save_passage(p_title text, p_ordinal integer) returns integer
language sql as $$
  select public.insert_document_chunks(
    '12121212-1212-4212-8212-121212121212',
    (select id from public.documents where title = p_title), 'test-embedding@512',
    jsonb_build_array(jsonb_build_object(
      'ordinal', p_ordinal, 'content', 'Text of ' || p_title, 'token_count', 10,
      'embedding', tests.unit(1)::text)));
$$;

-- One passage, saved; the document is then finished when p_finish.
create function tests.index(p_title text, p_finish boolean) returns void
language plpgsql as $$
begin
  perform tests.save_passage(p_title, 0);
  if p_finish then
    perform public.finish_document(
      '12121212-1212-4212-8212-121212121212',
      (select id from public.documents where title = p_title));
  end if;
end $$;

-- A claim on a batch of U's document, before it is embedded.
create function tests.claim(p_title text, p_ordinals integer[]) returns jsonb
language sql as $$
  select public.claim_document_chunks(
    '12121212-1212-4212-8212-121212121212',
    (select id from public.documents where title = p_title), p_ordinals);
$$;

create function tests.claimed(p_title text) returns boolean
language sql stable as $$
  select batch_claimed_until is not null from public.documents where title = p_title;
$$;

grant execute on all functions in schema tests to authenticated, service_role;

-- What each cleanup run returned.
create table tests.cleanup (run integer primary key, result jsonb not null);
grant select, insert on tests.cleanup to service_role;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('12121212-1212-4212-8212-121212121212', 'u@example.test');
select tests.create_user('34343434-3434-4343-8343-343434343434', 'v@example.test');
select tests.act_as_service();
select public.complete_onboarding('12121212-1212-4212-8212-121212121212', '2026-12-01');
select public.complete_onboarding('34343434-3434-4343-8343-343434343434', '2026-12-01');

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  not bool_or(has_function_privilege(r, f, 'execute'))
  and bool_and(has_function_privilege('service_role', f, 'execute')),
  'only the server claims batches, deletes documents and runs the cleanup')
from unnest(array['anon', 'authenticated']) as r,
     unnest(array['public.claim_document_chunks(uuid, uuid, integer[])',
                  'public.release_document_chunks(uuid, uuid)',
                  'public.delete_document(uuid, uuid)',
                  'public.document_cleanup(integer)']) as f;

-- ── deleting ──────────────────────────────────────────────────────────────────────────────
select tests.start('Report');
select tests.index('Report', true);
select tests.start('Notes');
select tests.act_as('12121212-1212-4212-8212-121212121212');
insert into public.knowledge_bases (id, name)
values ('cb000000-0000-4000-8000-0000000000a1', 'Work');
insert into public.knowledge_base_documents (knowledge_base_id, document_id)
select 'cb000000-0000-4000-8000-0000000000a1', id from public.documents where title = 'Report';
select tests.act_as_owner();
create table tests.report as select id, storage_path from public.documents where title = 'Report';
grant select on tests.report to service_role;
select tests.act_as_service();

select is(
  public.delete_document('12121212-1212-4212-8212-121212121212',
                         (select id from tests.report)),
  (select storage_path from tests.report),
  'deleting a document returns its file, for the Worker to delete');
select tests.act_as_owner();
select is(
  (select count(*)::int from public.documents where id = (select id from tests.report))
  + (select count(*)::int from public.document_chunks
     where document_id = (select id from tests.report))
  + (select count(*)::int from public.knowledge_base_documents
     where document_id = (select id from tests.report)),
  0, 'with its passages and its places in knowledge bases');
select is(
  (select action || ' ' || metadata::text from public.audit_logs
   where actor_id = '12121212-1212-4212-8212-121212121212' and target_type = 'document'),
  'document.delete {"bytes": 1000, "chunks": 1}',
  'and the audit log records it, with its size, never its name');
select tests.act_as_service();
select throws_ok(
  $$ select public.delete_document('34343434-3434-4343-8343-343434343434',
       (select id from public.documents where title = 'Notes')) $$,
  'P0002', 'document_not_found', 'nobody deletes someone else''s document');
select throws_ok(
  $$ select public.delete_document('12121212-1212-4212-8212-121212121212',
       (select id from tests.report)) $$,
  'P0002', 'document_not_found', 'nor one already gone');

-- ── the hourly cleanup ────────────────────────────────────────────────────────────────────
select public.delete_document('12121212-1212-4212-8212-121212121212',
                              (select id from public.documents where title = 'Notes'));
select tests.start('Stale upload');
select tests.start('Fresh upload');
select tests.start('Old but ready');
select tests.index('Old but ready', true);
select tests.start('Failed');
select public.fail_document('12121212-1212-4212-8212-121212121212',
                            (select id from public.documents where title = 'Failed'),
                            'file_mismatch');
select tests.act_as_owner();
-- A day and an hour without progress (the trigger would stamp the update with now()).
alter table public.documents disable trigger set_updated_at;
update public.documents set updated_at = now() - interval '25 hours'
where title in ('Stale upload', 'Old but ready');
alter table public.documents enable trigger set_updated_at;
-- Files the database held before the test (a local one keeps what end-to-end runs left) are
-- not the test's: new for now, so the cleanup leaves them out.
update storage.objects set created_at = now() where bucket_id = 'documents';
insert into storage.objects (bucket_id, name, created_at) values
  ('documents', tests.path('Stale upload'), now() - interval '25 hours'),
  ('documents', tests.path('Fresh upload'), now() - interval '10 minutes'),
  ('documents', tests.path('Old but ready'), now() - interval '2 days'),
  ('documents', tests.path('Failed'), now() - interval '2 hours'),
  ('documents', '12121212-1212-4212-8212-121212121212/gone/original.pdf',
   now() - interval '2 hours'),
  ('documents', '12121212-1212-4212-8212-121212121212/uploading/original.pdf',
   now() - interval '5 minutes'),
  ('attachments', '12121212-1212-4212-8212-121212121212/message/photo.png',
   now() - interval '2 days');
create table tests.expected as
select to_jsonb(array(
  select unnest(array['12121212-1212-4212-8212-121212121212/gone/original.pdf',
                      tests.path('Failed'), tests.path('Stale upload')])
  order by 1)) as paths;
select tests.act_as_service();
insert into tests.cleanup select 1, public.document_cleanup();
insert into tests.cleanup select 2, public.document_cleanup();
insert into tests.cleanup select 3, public.document_cleanup(2);
select tests.act_as_owner();

select is(
  (select result ->> 'abandoned' from tests.cleanup where run = 1), '1',
  'a document left unfinished for a day is deleted');
select is(
  (select result -> 'paths' from tests.cleanup where run = 1),
  (select paths from tests.expected),
  'with its file, and every file over an hour old that no unfinished or ready document owns');
select is(
  (select array_agg(title order by title) from public.documents
   where owner_id = '12121212-1212-4212-8212-121212121212'),
  array['Failed', 'Fresh upload', 'Old but ready'],
  'unfinished documents with recent progress, ready ones and failed ones stay');
select is(
  (select result from tests.cleanup where run = 2),
  jsonb_build_object('abandoned', 0, 'paths', (select paths from tests.expected)),
  'a file left behind is returned again the next hour');
select is(
  (select jsonb_array_length(result -> 'paths') from tests.cleanup where run = 3), 2,
  'a limited number at a time');

-- ── one batch at a time ───────────────────────────────────────────────────────────────────
select public.create_document(
  '12121212-1212-4212-8212-121212121212', 'Manual', 'Manual.txt', 'text/plain', 1000,
  encode(sha256(convert_to('Manual', 'UTF8')), 'hex'), 'test 1', null, null, 'english', 3, 30);

select is(
  tests.claim('Manual', array[1, 0]),
  '{"title": "Manual", "stored": 0, "missing": [0, 1]}'::jsonb,
  'a claim returns the passages still missing, for the server to embed');
select throws_ok(
  $$ select tests.claim('Manual', array[2]) $$,
  'P0001', 'document_busy', 'meanwhile, the document''s other batches wait');
select tests.save_passage('Manual', 0);
select is(
  tests.claim('Manual', array[0, 1]),
  '{"title": "Manual", "stored": 1, "missing": [1]}'::jsonb,
  'saving a batch ends the claim, and saved passages aren''t embedded again');
select public.release_document_chunks(
  '12121212-1212-4212-8212-121212121212',
  (select id from public.documents where title = 'Manual'));
select lives_ok(
  $$ select tests.claim('Manual', array[1]) $$, 'a released claim lets the next batch start');
select tests.act_as_owner();
update public.documents set batch_claimed_until = now() - interval '1 second'
where title = 'Manual';
select tests.act_as_service();
select lives_ok(
  $$ select tests.claim('Manual', array[1, 2]) $$, 'and a claim runs out after 30 seconds');
select tests.save_passage('Manual', 1);
select tests.save_passage('Manual', 2);
select is(
  tests.claim('Manual', array[2, 0]),
  '{"title": "Manual", "stored": 3, "missing": []}'::jsonb,
  'a batch already saved needs nothing embedded');
select ok(not tests.claimed('Manual'), 'so nothing is claimed');
select throws_ok(
  $$ select tests.claim('Manual', array[3]) $$,
  '22023', 'invalid_chunks', 'only passages of the document can be claimed');
select throws_ok(
  $$ select tests.claim('Manual', array[1, 1]) $$,
  '22023', 'invalid_chunks', 'each once in a batch');
select throws_ok(
  $$ select tests.claim('Manual', '{}') $$,
  '22023', 'invalid_chunks', 'and at least one');
select throws_ok(
  $$ select public.claim_document_chunks('34343434-3434-4343-8343-343434343434',
       (select id from public.documents where title = 'Manual'), array[0]) $$,
  'P0002', 'document_not_found', 'nobody claims someone else''s document');
select public.finish_document(
  '12121212-1212-4212-8212-121212121212',
  (select id from public.documents where title = 'Manual'));
select throws_ok(
  $$ select tests.claim('Manual', array[0]) $$,
  'P0001', 'document_not_open', 'nor a finished one');
select tests.claim('Fresh upload', array[0]);
select public.create_document(
  '12121212-1212-4212-8212-121212121212', 'Fresh upload', 'Fresh upload.txt', 'text/plain',
  1000, encode(sha256(convert_to('Fresh upload', 'UTF8')), 'hex'), 'test 1', null, null,
  'english', 2, 20);
select ok(not tests.claimed('Fresh upload'), 'a document started over loses its claim');
select tests.claim('Fresh upload', array[0]);
select public.fail_document(
  '12121212-1212-4212-8212-121212121212',
  (select id from public.documents where title = 'Fresh upload'), 'file_mismatch');
select ok(not tests.claimed('Fresh upload'), 'and so does a failed one');

-- ── knowledge bases ───────────────────────────────────────────────────────────────────────
select tests.act_as('34343434-3434-4343-8343-343434343434');
insert into public.knowledge_bases (name) select 'Collection ' || n from generate_series(1, 50) n;
select is(
  (select count(*)::int from public.knowledge_bases), 50, 'a person may make 50 knowledge bases');
select throws_ok(
  $$ insert into public.knowledge_bases (name) values ('One more') $$,
  'P0001', 'knowledge_base_limit_reached', 'but no more');
select tests.act_as('12121212-1212-4212-8212-121212121212');
select lives_ok(
  $$ insert into public.knowledge_bases (name) values ('Mine') $$,
  'someone else''s knowledge bases don''t count against yours');

select * from finish();
rollback;
