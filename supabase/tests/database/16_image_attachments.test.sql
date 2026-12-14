-- Images in chat (Phase 8): the server creates and finishes attachments within each person's
-- limits, a message sends a person's own ready images, every message of a turn's thread lists
-- its images, and the hourly cleanup clears images never sent and files nothing owns.
--   U = 12121212-…, V = 34343434-…; conversations c5…01 and c5…02 (U's), c5…03 (V's)
begin;
\ir _helpers.psql

select plan(44);

-- Images by name, so later steps can refer to the ids the server gave them.
create table tests.images (name text primary key, id uuid not null);
grant select, insert on tests.images to authenticated, service_role;

create function tests.image(p_name text) returns uuid
language sql stable as $$
  select id from tests.images where name = p_name;
$$;

-- A started image of p_owner's (a PNG of 1,000 bytes), then finished at 640×480 when p_finish.
create function tests.upload(p_owner uuid, p_name text, p_finish boolean default true)
returns uuid
language plpgsql as $$
declare
  v_id uuid;
begin
  v_id := (public.create_attachment(p_owner, 'image/png', 1000) ->> 'id')::uuid;
  if p_finish then
    perform public.finish_attachment(p_owner, v_id, 900, 640, 480);
  end if;
  insert into tests.images values (p_name, v_id);
  return v_id;
end $$;

grant execute on all functions in schema tests to authenticated, service_role;

-- What each cleanup run returned.
create table tests.cleanup (run integer primary key, result jsonb not null);
grant select, insert on tests.cleanup to service_role;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('12121212-1212-4212-8212-121212121212', 'u@example.test');
select tests.create_user('34343434-3434-4434-8434-343434343434', 'v@example.test');
select tests.create_user('56565656-5656-4656-8656-565656565656', 'new@example.test');
select tests.act_as_service();
select public.complete_onboarding('12121212-1212-4212-8212-121212121212', '2026-12-01');
select public.complete_onboarding('34343434-3434-4434-8434-343434343434', '2026-12-01');

select tests.act_as('12121212-1212-4212-8212-121212121212');
insert into public.conversations (id) values
  ('c5000000-0000-4000-8000-000000000001'), ('c5000000-0000-4000-8000-000000000002');
select tests.act_as('34343434-3434-4434-8434-343434343434');
insert into public.conversations (id) values ('c5000000-0000-4000-8000-000000000003');

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  not bool_or(has_function_privilege(r, f, 'execute'))
  and bool_and(has_function_privilege('service_role', f, 'execute')),
  'only the server creates, finishes and deletes images and runs their cleanup')
from unnest(array['anon', 'authenticated']) as r,
     unnest(array['public.create_attachment(uuid, text, integer)',
                  'public.finish_attachment(uuid, uuid, integer, integer, integer)',
                  'public.delete_attachment(uuid, uuid)',
                  'public.attachment_cleanup(integer)']) as f;
select ok(
  not has_function_privilege('anon', 'private.attach_images(uuid, uuid[])', 'execute'),
  'anonymous visitors can''t attach images');

-- ── starting an upload ────────────────────────────────────────────────────────────────────
select tests.act_as_service();
select tests.upload('12121212-1212-4212-8212-121212121212', 'cat');
select tests.upload('12121212-1212-4212-8212-121212121212', 'dog');
select tests.upload('12121212-1212-4212-8212-121212121212', 'uploading', false);
select tests.upload('34343434-3434-4434-8434-343434343434', 'v-image');
select tests.act_as_owner();

select matches(
  (select storage_path from public.attachments where id = tests.image('cat')),
  '^12121212-1212-4212-8212-121212121212/[0-9a-f-]{36}/image\.png$',
  'an image is kept at {owner}/{id}/image.png: nothing a user typed reaches the path');
select is(
  (select storage_path from public.attachments where id = tests.image('cat')),
  '12121212-1212-4212-8212-121212121212/' || tests.image('cat') || '/image.png',
  'under its own id');
select is(
  (select status || ' ' || size_bytes || ' ' || width || 'x' || height
   from public.attachments where id = tests.image('cat')),
  'ready 900 640x480', 'a finished image keeps the size and dimensions read from its file');
select is(
  (select status || ' ' || coalesce(width::text, 'no width')
   from public.attachments where id = tests.image('uploading')),
  'uploading no width', 'one still uploading has no dimensions yet');
select is(
  (select images_uploaded from public.user_daily_usage
   where user_id = '12121212-1212-4212-8212-121212121212'
     and day = (now() at time zone 'utc')::date),
  3, 'each start counts towards the day''s images');

select tests.act_as_service();
select is(
  public.create_attachment('12121212-1212-4212-8212-121212121212', 'image/jpeg', 10)
    ->> 'storage_path' like '%/image.jpg',
  true, 'a JPEG is kept as image.jpg');
select throws_ok(
  $$ select public.create_attachment('12121212-1212-4212-8212-121212121212', 'image/gif', 10) $$,
  '22023', 'invalid_image', 'only PNG, JPEG and WebP images');
select throws_ok(
  $$ select public.create_attachment('12121212-1212-4212-8212-121212121212', 'image/png',
                                     5242881) $$,
  '22023', 'invalid_image', 'of at most 5 MB');
select throws_ok(
  $$ select public.create_attachment('12121212-1212-4212-8212-121212121212', 'image/png', 0) $$,
  '22023', 'invalid_image', 'and not empty');
select throws_ok(
  $$ select public.create_attachment('56565656-5656-4656-8656-565656565656', 'image/png', 10) $$,
  'P0001', 'onboarding_required', 'images wait until a person has finished signing up');

-- ── finishing ─────────────────────────────────────────────────────────────────────────────
select throws_ok(
  format($$ select public.finish_attachment('34343434-3434-4434-8434-343434343434', %L, 10,
                                            10, 10) $$, tests.image('uploading')),
  'P0002', 'attachment_not_found', 'nobody finishes someone else''s image');
select throws_ok(
  format($$ select public.finish_attachment('12121212-1212-4212-8212-121212121212', %L, 10,
                                            2049, 10) $$, tests.image('uploading')),
  '22023', 'invalid_image', 'an image is at most 2,048 pixels on a side');
select is(
  public.finish_attachment('12121212-1212-4212-8212-121212121212', tests.image('cat'), 1, 1, 1)
    ->> 'width',
  '640', 'finishing a ready image again changes nothing');

-- ── what users see ────────────────────────────────────────────────────────────────────────
select tests.act_as('34343434-3434-4434-8434-343434343434');
select is(
  (select array_agg(id) from public.attachments), array[tests.image('v-image')],
  'a person sees only their own images');
select throws_ok(
  $$ insert into public.attachments (storage_path, mime_type, size_bytes)
     values ('x/y/image.png', 'image/png', 1) $$,
  '42501', null, 'and can''t write them');
select throws_ok(
  format($$ update public.attachments set conversation_id = %L where id = %L $$,
         'c5000000-0000-4000-8000-000000000003', tests.image('v-image')),
  '42501', null, 'nor send one by changing it');

-- ── sending images ────────────────────────────────────────────────────────────────────────
select tests.act_as('12121212-1212-4212-8212-121212121212');
insert into tests.turns values
  ('two', public.begin_turn('c5000000-0000-4000-8000-000000000001', null, 'What are these?',
                            p_attachment_ids => array[tests.image('dog'), tests.image('cat')]));

select results_eq(
  $$ select attachment_id, position from public.message_attachments
     where message_id = tests.turn_id('two', 'user_message_id') order by position $$,
  format($$ values (%L::uuid, 0::smallint), (%L::uuid, 1::smallint) $$,
         tests.image('dog'), tests.image('cat')),
  'a message sends its images, in order');
select is(
  (select array_agg(distinct conversation_id) from public.attachments
   where id in (tests.image('dog'), tests.image('cat'))),
  array['c5000000-0000-4000-8000-000000000001'::uuid],
  'and they join its conversation');
select is(
  (select result -> 'thread' -> -1 -> 'images' from tests.turns where name = 'two'),
  jsonb_build_array(
    jsonb_build_object('id', tests.image('dog'), 'mime_type', 'image/png', 'width', 640,
                       'height', 480),
    jsonb_build_object('id', tests.image('cat'), 'mime_type', 'image/png', 'width', 640,
                       'height', 480)),
  'the turn learns the message''s images');

-- An edit: a new message after the same parent, sending one of the images again.
insert into tests.turns values
  ('edit', public.begin_turn('c5000000-0000-4000-8000-000000000001', null, 'And this one?',
                             p_attachment_ids => array[tests.image('cat')]));
select is(
  (select jsonb_array_length(result -> 'thread' -> -1 -> 'images')
   from tests.turns where name = 'edit'),
  1, 'an edited message may send an image of its conversation again');
insert into tests.turns values
  ('later', public.begin_turn('c5000000-0000-4000-8000-000000000001',
                              tests.turn_id('edit', 'assistant_message_id'), 'Thanks'));
select is(
  (select jsonb_agg(jsonb_array_length(m -> 'images'))
   from tests.turns, jsonb_array_elements(result -> 'thread') m where name = 'later'),
  '[1, 0, 0]'::jsonb, 'every message of a later turn''s thread lists its images');

select throws_ok(
  format($$ select public.begin_turn('c5000000-0000-4000-8000-000000000002', null, 'Hi',
                                     p_attachment_ids => array[%L::uuid]) $$,
         tests.image('cat')),
  'P0002', 'attachment_not_found', 'an image stays in the conversation that sent it');
select throws_ok(
  format($$ select public.begin_turn('c5000000-0000-4000-8000-000000000002', null, 'Hi',
                                     p_attachment_ids => array[%L::uuid]) $$,
         tests.image('uploading')),
  'P0002', 'attachment_not_found', 'only a ready image can be sent');
select throws_ok(
  format($$ select public.begin_turn('c5000000-0000-4000-8000-000000000002', null, 'Hi',
                                     p_attachment_ids => array[%L::uuid]) $$,
         tests.image('v-image')),
  'P0002', 'attachment_not_found', 'nobody sends someone else''s image');
select throws_ok(
  format($$ select public.begin_turn('c5000000-0000-4000-8000-000000000001', null, 'Hi',
                                     p_attachment_ids => array[%L::uuid, %L::uuid]) $$,
         tests.image('cat'), tests.image('cat')),
  'P0002', 'attachment_not_found', 'nor the same image twice');
select throws_ok(
  $$ select public.begin_turn('c5000000-0000-4000-8000-000000000001', null, 'Hi',
                              p_attachment_ids => array[null::uuid]) $$,
  'P0002', 'attachment_not_found', 'nor a missing one');
select throws_ok(
  format($$ select public.begin_turn('c5000000-0000-4000-8000-000000000001', null, 'Hi',
                                     p_attachment_ids => array[%L, %L, %L, %L, %L]::uuid[]) $$,
         tests.image('cat'), tests.image('dog'), gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid()),
  '22023', 'too_many_images', 'a message sends at most 4 images');
select is(
  (select count(*)::int from public.messages
   where conversation_id = 'c5000000-0000-4000-8000-000000000002'),
  0, 'a refused message isn''t saved');

select tests.act_as('34343434-3434-4434-8434-343434343434');
select is(
  (select count(*)::int from public.message_attachments), 0,
  'nobody sees which images someone else''s messages sent');
select is(
  private.message_images(tests.turn_id('two', 'user_message_id')), '[]'::jsonb,
  'nor their details');

-- ── deleting ──────────────────────────────────────────────────────────────────────────────
select tests.act_as_service();
select is(
  public.delete_attachment('34343434-3434-4434-8434-343434343434', tests.image('v-image')),
  '34343434-3434-4434-8434-343434343434/' || tests.image('v-image') || '/image.png',
  'deleting an unsent image returns its file, for the Worker to delete');
select throws_ok(
  format($$ select public.delete_attachment('12121212-1212-4212-8212-121212121212', %L) $$,
         tests.image('cat')),
  'P0001', 'attachment_sent', 'a sent image stays with its conversation');
select throws_ok(
  format($$ select public.delete_attachment('34343434-3434-4434-8434-343434343434', %L) $$,
         tests.image('uploading')),
  'P0002', 'attachment_not_found', 'nobody deletes someone else''s image');

-- ── limits ────────────────────────────────────────────────────────────────────────────────
-- V has nothing left: 20 images wait unsent.
select tests.upload('34343434-3434-4434-8434-343434343434', 'v' || n, false)
from generate_series(1, 20) n;
select throws_ok(
  $$ select public.create_attachment('34343434-3434-4434-8434-343434343434', 'image/png', 10) $$,
  'P0001', 'image_unsent_limit_reached', 'at most 20 images wait unsent');
select tests.act_as_owner();
update public.attachments set status = 'ready', width = 1, height = 1, ready_at = now(),
  conversation_id = 'c5000000-0000-4000-8000-000000000003', size_bytes = 5242880
where owner_id = '34343434-3434-4434-8434-343434343434';
select tests.act_as_service();
select throws_ok(
  $$ select public.create_attachment('34343434-3434-4434-8434-343434343434', 'image/png', 1) $$,
  'P0001', 'image_storage_limit_reached', 'a person keeps at most 100 MB of images');
select tests.act_as_owner();
update public.user_daily_usage set images_uploaded = 40
where user_id = '12121212-1212-4212-8212-121212121212'
  and day = (now() at time zone 'utc')::date;
select tests.act_as_service();
select throws_ok(
  $$ select public.create_attachment('12121212-1212-4212-8212-121212121212', 'image/png', 1) $$,
  'P0001', 'image_daily_limit_reached', 'and uploads at most 40 a day');

-- ── the hourly cleanup ────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
update public.user_daily_usage set images_uploaded = 0;
select tests.act_as_service();
select tests.upload('12121212-1212-4212-8212-121212121212', 'stale');
select tests.upload('12121212-1212-4212-8212-121212121212', 'fresh');
select tests.act_as_owner();
update public.attachments set created_at = now() - interval '25 hours'
where id in (tests.image('stale'), tests.image('cat'));
-- Files the database held before the test are not the test's: new for now, so the cleanup
-- leaves them out.
update storage.objects set created_at = now() where bucket_id = 'attachments';
insert into storage.objects (bucket_id, name, created_at)
select 'attachments', storage_path, now() - interval '2 days'
from public.attachments where id in (tests.image('stale'), tests.image('cat'));
insert into storage.objects (bucket_id, name, created_at) values
  ('attachments', '12121212-1212-4212-8212-121212121212/gone/image.png',
   now() - interval '2 hours'),
  ('attachments', '12121212-1212-4212-8212-121212121212/uploading/image.png',
   now() - interval '5 minutes'),
  ('documents', '12121212-1212-4212-8212-121212121212/doc/original.pdf',
   now() - interval '2 days');
create table tests.expected as
select to_jsonb(array(
  select unnest(array['12121212-1212-4212-8212-121212121212/gone/image.png',
                      (select storage_path from public.attachments
                       where id = tests.image('stale'))])
  order by 1)) as paths;
grant select on tests.expected to service_role;
select tests.act_as_service();
insert into tests.cleanup select 1, public.attachment_cleanup();
insert into tests.cleanup select 2, public.attachment_cleanup();
insert into tests.cleanup select 3, public.attachment_cleanup(1);
select tests.act_as_owner();

select is(
  (select result ->> 'abandoned' from tests.cleanup where run = 1), '1',
  'an image never sent for a day is deleted');
select is(
  (select result -> 'paths' from tests.cleanup where run = 1),
  (select paths from tests.expected),
  'with its file, and every attachment file over an hour old that no image owns');
select is(
  (select count(*)::int from public.attachments
   where id in (tests.image('cat'), tests.image('fresh'))),
  2, 'sent images and recent ones stay');
select is(
  (select result from tests.cleanup where run = 2),
  jsonb_build_object('abandoned', 0, 'paths', (select paths from tests.expected)),
  'a file left behind is returned again the next hour');
select is(
  (select jsonb_array_length(result -> 'paths') from tests.cleanup where run = 3), 1,
  'a limited number at a time');

-- ── a deleted conversation takes its images ───────────────────────────────────────────────
select tests.act_as('12121212-1212-4212-8212-121212121212');
delete from public.conversations where id = 'c5000000-0000-4000-8000-000000000001';
select tests.act_as_owner();
select is(
  (select count(*)::int from public.attachments
   where id in (tests.image('cat'), tests.image('dog')))
  + (select count(*)::int from public.message_attachments
     where owner_id = '12121212-1212-4212-8212-121212121212'),
  0, 'deleting a conversation deletes the images it sent, for the cleanup to clear their files');

select * from finish();
rollback;
