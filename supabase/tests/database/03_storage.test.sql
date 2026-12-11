-- Storage (DATABASE_DESIGN §6): files live under {owner_id}/…; users read and delete only their
-- own, and nobody uploads or changes a file except through the API's signed upload URLs.
--   A = 11111111-…, B = 22222222-…
begin;
\ir _helpers.psql

select plan(7);

select tests.create_user('11111111-1111-4111-8111-111111111111', 'a@example.test');
select tests.create_user('22222222-2222-4222-8222-222222222222', 'b@example.test');

insert into storage.objects (bucket_id, name, owner_id) values
  ('documents', '11111111-1111-4111-8111-111111111111/doc-1/report.pdf', '11111111-1111-4111-8111-111111111111'),
  ('attachments', '11111111-1111-4111-8111-111111111111/msg-1/photo.png', '11111111-1111-4111-8111-111111111111'),
  ('documents', '22222222-2222-4222-8222-222222222222/doc-2/notes.txt', '22222222-2222-4222-8222-222222222222'),
  -- A's id appears in the path, but not as the first folder.
  ('documents', 'shared/11111111-1111-4111-8111-111111111111/doc-3/x.pdf', '11111111-1111-4111-8111-111111111111');

select tests.act_as('11111111-1111-4111-8111-111111111111');
select results_eq(
  $$ select bucket_id, name from storage.objects order by bucket_id, name $$,
  $$ values ('attachments'::text, '11111111-1111-4111-8111-111111111111/msg-1/photo.png'::text),
            ('documents', '11111111-1111-4111-8111-111111111111/doc-1/report.pdf') $$,
  'a user sees only the files in their own folder');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     values ('documents', '11111111-1111-4111-8111-111111111111/doc-9/new.pdf') $$,
  '42501', 'new row violates row-level security policy for table "objects"', 'users cannot upload directly, even into their own folder');
with u as (update storage.objects set metadata = '{"size": 1}' returning 1)
select is((select count(*)::int from u), 0, 'users cannot change files');

-- The Storage API sets this flag when it deletes; it then runs the delete with the user's token.
select set_config('storage.allow_delete_query', 'true', true);
with d as (
  delete from storage.objects where name = '22222222-2222-4222-8222-222222222222/doc-2/notes.txt' returning 1
)
select is((select count(*)::int from d), 0, 'a user cannot delete another user''s file');
with d as (
  delete from storage.objects where name = '11111111-1111-4111-8111-111111111111/doc-1/report.pdf' returning 1
)
select is((select count(*)::int from d), 1, 'a user can delete their own file');

select throws_ok(
  $$ insert into storage.buckets (id, name, public) values ('mine', 'mine', true) $$,
  '42501', 'new row violates row-level security policy for table "buckets"', 'users cannot create buckets');

select tests.act_as_anon();
select is((select count(*)::int from storage.objects), 0, 'without a sign-in nobody sees any file');

select * from finish();
rollback;
