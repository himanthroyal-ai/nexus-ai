-- NEXUS AI: images in chat (Phase 8; ARCHITECTURE §9, DATABASE_DESIGN §3.2, §6, SECURITY §11).
-- A person attaches up to 4 images to a message. The browser shrinks each one and saves it again
-- (which drops its location and camera details), the Worker checks what arrived, and the image
-- goes to a model that can see, with the message it came with.
--
-- An image is an attachment: uploaded first, through a signed link the Worker issues, then
-- checked and marked ready, then joined to the message that sends it (begin_turn). Users can
-- read their own attachments; only the server writes them.
--
-- Limits (IMAGE_LIMITS in packages/shared):
-- - 5 MB a file and at most 2,048 pixels on a side: the browser sends at most 1,280;
-- - 4 images a message;
-- - 40 images uploaded per person per UTC day, and 20 waiting unsent;
-- - 100 MB of images per person: Storage's free 1 GB is shared by everyone.

-- ── attachments ───────────────────────────────────────────────────────────────────────────
-- conversation_id: set when a message first sends the image. An image stays in that
-- conversation, and goes with it. width and height: read from the file by the Worker.
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  conversation_id uuid,
  storage_path text not null unique check (char_length(storage_path) <= 200),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 5242880),
  status text not null default 'uploading' check (status in ('uploading', 'ready')),
  width integer check (width between 1 and 2048),
  height integer check (height between 1 and 2048),
  created_at timestamptz not null default now(),
  ready_at timestamptz,
  unique (id, owner_id),
  foreign key (conversation_id, owner_id) references public.conversations (id, owner_id)
    on delete cascade,
  check ((status = 'ready') = (width is not null and height is not null and ready_at is not null)),
  check (conversation_id is null or status = 'ready')
);

create index attachments_owner_idx on public.attachments (owner_id, created_at);
create index attachments_conversation_idx on public.attachments (conversation_id)
  where conversation_id is not null;
create index attachments_unsent_idx on public.attachments (created_at)
  where conversation_id is null;

alter table public.attachments enable row level security;
create policy "attachments: read own" on public.attachments
  for select to authenticated using (owner_id = (select auth.uid()));

revoke all on public.attachments from anon, authenticated;
grant select on public.attachments to authenticated;

-- ── message_attachments: which images a message sent, in order ────────────────────────────
-- Editing a message makes a new one, which may send the same images again, so an image can
-- belong to several messages of its conversation.
create table public.message_attachments (
  message_id uuid not null,
  attachment_id uuid not null,
  owner_id uuid not null,
  position smallint not null check (position between 0 and 3),
  primary key (message_id, attachment_id),
  unique (message_id, position),
  foreign key (message_id, owner_id) references public.messages (id, owner_id)
    on delete cascade,
  foreign key (attachment_id, owner_id) references public.attachments (id, owner_id)
    on delete cascade
);

create index message_attachments_attachment_idx on public.message_attachments (attachment_id);

alter table public.message_attachments enable row level security;
create policy "message_attachments: read own" on public.message_attachments
  for select to authenticated using (owner_id = (select auth.uid()));

revoke all on public.message_attachments from anon, authenticated;
grant select on public.message_attachments to authenticated;

-- Images a person uploaded today (the daily limit above).
alter table public.user_daily_usage
  add column images_uploaded integer not null default 0 check (images_uploaded >= 0);

-- ── create_attachment (system RPC): an upload starts ──────────────────────────────────────
-- The Worker calls it before it issues the signed upload link, with the type and size the
-- browser declared; it checks both again when the file has arrived (finish_attachment). The
-- file goes to {owner_id}/{attachment_id}/image.{extension}: nothing a user typed reaches a
-- storage path. Raises onboarding_required, invalid_image, image_daily_limit_reached,
-- image_unsent_limit_reached or image_storage_limit_reached. Returns the attachment.
create function public.create_attachment(
  p_owner_id uuid,
  p_mime_type text,
  p_size_bytes integer
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_today date := (now() at time zone 'utc')::date;
  v_row public.attachments;
begin
  -- One start at a time per person, so two uploads can't both take the last free place.
  perform pg_advisory_xact_lock(hashtextextended('nexus.attachments:' || p_owner_id::text, 0));

  if not exists (
    select 1 from public.profiles p
    where p.id = p_owner_id and p.age_confirmed_at is not null and p.terms_accepted_at is not null
  ) then
    raise exception 'onboarding_required' using errcode = 'P0001';
  end if;

  if p_mime_type is null or p_mime_type not in ('image/png', 'image/jpeg', 'image/webp')
     or p_size_bytes is null or p_size_bytes not between 1 and 5242880 then
    raise exception 'invalid_image' using errcode = '22023';
  end if;

  if coalesce(
       (select u.images_uploaded from public.user_daily_usage u
        where u.user_id = p_owner_id and u.day = v_today),
       0) >= 40 then
    raise exception 'image_daily_limit_reached' using errcode = 'P0001';
  end if;
  if (select count(*) from public.attachments a
      where a.owner_id = p_owner_id and a.conversation_id is null) >= 20 then
    raise exception 'image_unsent_limit_reached' using errcode = 'P0001';
  end if;
  if coalesce(
       (select sum(a.size_bytes) from public.attachments a where a.owner_id = p_owner_id),
       0) + p_size_bytes > 104857600 then
    raise exception 'image_storage_limit_reached' using errcode = 'P0001';
  end if;

  insert into public.attachments (id, owner_id, storage_path, mime_type, size_bytes)
  values (
    v_id, p_owner_id,
    p_owner_id::text || '/' || v_id::text || '/image.' || case p_mime_type
      when 'image/png' then 'png'
      when 'image/jpeg' then 'jpg'
      when 'image/webp' then 'webp'
    end,
    p_mime_type, p_size_bytes
  )
  returning * into v_row;

  insert into public.user_daily_usage (user_id, day, images_uploaded)
  values (p_owner_id, v_today, 1)
  on conflict (user_id, day) do update
    set images_uploaded = public.user_daily_usage.images_uploaded + 1;

  return to_jsonb(v_row);
end;
$$;
revoke execute on function public.create_attachment(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.create_attachment(uuid, text, integer) to service_role;

-- ── finish_attachment (system RPC): the file arrived and passed the Worker's checks ───────
-- p_size_bytes, p_width and p_height are what the Worker read from the file itself. A ready
-- attachment is returned as it is. Raises attachment_not_found or invalid_image.
create function public.finish_attachment(
  p_owner_id uuid,
  p_attachment_id uuid,
  p_size_bytes integer,
  p_width integer,
  p_height integer
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.attachments;
begin
  select a.* into v_row
  from public.attachments a
  where a.id = p_attachment_id and a.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'attachment_not_found' using errcode = 'P0002';
  end if;
  if v_row.status = 'ready' then
    return to_jsonb(v_row);
  end if;

  if p_size_bytes is null or p_size_bytes not between 1 and 5242880
     or p_width is null or p_width not between 1 and 2048
     or p_height is null or p_height not between 1 and 2048 then
    raise exception 'invalid_image' using errcode = '22023';
  end if;

  update public.attachments a
  set status = 'ready', size_bytes = p_size_bytes, width = p_width, height = p_height,
      ready_at = now()
  where a.id = v_row.id
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;
revoke execute on function public.finish_attachment(uuid, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.finish_attachment(uuid, uuid, integer, integer, integer)
  to service_role;

-- ── delete_attachment (system RPC): a person removes an image before sending it ───────────
-- A sent image stays with its conversation. Returns the file's path, which the Worker deletes
-- from Storage. Raises attachment_not_found or attachment_sent.
create function public.delete_attachment(p_owner_id uuid, p_attachment_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.attachments;
begin
  select a.* into v_row
  from public.attachments a
  where a.id = p_attachment_id and a.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'attachment_not_found' using errcode = 'P0002';
  end if;
  if v_row.conversation_id is not null then
    raise exception 'attachment_sent' using errcode = 'P0001';
  end if;

  delete from public.attachments a where a.id = v_row.id;
  return v_row.storage_path;
end;
$$;
revoke execute on function public.delete_attachment(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.delete_attachment(uuid, uuid) to service_role;

-- ── attachment_cleanup (system RPC): the hourly job ───────────────────────────────────────
-- - Images uploaded more than a day ago and never sent are deleted.
-- - Their files are returned, with every file in the attachments bucket older than an hour
--   that no attachment owns: one whose conversation or account was deleted, or whose delete
--   from Storage failed. The hour spares a file that is still being uploaded.
-- At most p_limit images and p_limit other files a run. Returns {abandoned, paths}.
create function public.attachment_cleanup(p_limit integer default 500)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  with abandoned as (
    delete from public.attachments a
    where a.id in (
      select u.id from public.attachments u
      where u.conversation_id is null and u.created_at < now() - interval '1 day'
      order by u.created_at
      limit p_limit
    )
    returning a.storage_path
  ),
  -- Read before the deletes above, which add their own files.
  orphans as (
    select o.name
    from storage.objects o
    where o.bucket_id = 'attachments'
      and o.created_at < now() - interval '1 hour'
      and not exists (select 1 from public.attachments a where a.storage_path = o.name)
    order by o.created_at
    limit p_limit
  )
  select jsonb_build_object(
    'abandoned', (select count(*) from abandoned),
    'paths', coalesce(
      (select jsonb_agg(f.path order by f.path)
       from (select a.storage_path as path from abandoned a
             union
             select o.name from orphans o) f),
      '[]'::jsonb));
$$;
revoke execute on function public.attachment_cleanup(integer) from public, anon, authenticated;
grant execute on function public.attachment_cleanup(integer) to service_role;

-- ── private.attach_images: a message sends images ─────────────────────────────────────────
-- Called by begin_turn, as the signed-in user, for the message it has just written. Each image
-- must be the user's, ready, and new or already in this conversation; at most 4, none twice.
-- Users can't write either table, so this runs as its owner, for auth.uid() only. Raises
-- too_many_images or attachment_not_found.
create function private.attach_images(p_message_id uuid, p_attachment_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_conversation_id uuid;
  v_count integer := coalesce(cardinality(p_attachment_ids), 0);
begin
  if v_count = 0 then
    return;
  end if;
  if v_count > 4 then
    raise exception 'too_many_images' using errcode = '22023';
  end if;

  select m.conversation_id into v_conversation_id
  from public.messages m
  where m.id = p_message_id and m.owner_id = v_uid and m.role = 'user';
  if v_uid is null or not found then
    raise exception 'message_not_found' using errcode = 'P0002';
  end if;

  -- One row per id that qualifies, so a missing id, or one given twice, falls short.
  if (select count(*) from public.attachments a
      where a.id = any (p_attachment_ids) and a.owner_id = v_uid and a.status = 'ready'
        and (a.conversation_id is null or a.conversation_id = v_conversation_id)) <> v_count
  then
    raise exception 'attachment_not_found' using errcode = 'P0002';
  end if;

  update public.attachments a
  set conversation_id = v_conversation_id
  where a.id = any (p_attachment_ids) and a.conversation_id is null;

  insert into public.message_attachments (message_id, attachment_id, owner_id, position)
  select p_message_id, x.id, v_uid, (x.n - 1)::smallint
  from unnest(p_attachment_ids) with ordinality as x (id, n);
end;
$$;
revoke execute on function private.attach_images(uuid, uuid[]) from public;
grant execute on function private.attach_images(uuid, uuid[]) to authenticated;

-- ── private.message_images: a message's images, in order ──────────────────────────────────
-- [{id, mime_type, width, height}], as the caller sees them.
create function private.message_images(p_message_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id, 'mime_type', a.mime_type, 'width', a.width, 'height', a.height)
      order by ma.position),
    '[]'::jsonb)
  from public.message_attachments ma
  join public.attachments a on a.id = ma.attachment_id
  where ma.message_id = p_message_id;
$$;
revoke execute on function private.message_images(uuid) from public;
grant execute on function private.message_images(uuid) to authenticated, service_role;

-- ── private.turn_context: each message of the thread lists its images ─────────────────────
-- Same as before, plus `images` on each message of the thread.
create or replace function private.turn_context(
  p_conversation_id uuid,
  p_user_message_id uuid,
  p_assistant_message_id uuid
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'user_message_id', p_user_message_id,
    'assistant_message_id', p_assistant_message_id,
    'title', c.title,
    'summary', c.summary,
    'summary_through_id', c.summary_through_id,
    'model_preference', c.model_preference,
    'private_context', c.private_context,
    'thread', (
      select coalesce(
        jsonb_agg(
          (to_jsonb(t) - 'ordinality' - 'parts')
            || jsonb_build_object('images', private.message_images(t.id))
          order by t.ordinality),
        '[]'::jsonb)
      from (
        select * from public.get_thread(p_user_message_id) with ordinality
        order by ordinality desc
        limit 100
      ) t
    ),
    'preferences', (
      select to_jsonb(up) - 'user_id' - 'created_at' - 'updated_at'
      from public.user_preferences up
      where up.user_id = c.owner_id
    ),
    -- For the date and time in the system prompt.
    'timezone', (select p.timezone from public.profiles p where p.id = c.owner_id)
  )
  from public.conversations c
  where c.id = p_conversation_id;
$$;

-- ── begin_turn: a message may send images ─────────────────────────────────────────────────
-- Same as before, plus p_attachment_ids: the ready images the message sends, in order
-- (private.attach_images). A message still needs text.
drop function public.begin_turn(uuid, uuid, text, real, extensions.halfvec, text);
create function public.begin_turn(
  p_conversation_id uuid,
  p_parent_id uuid,
  p_content text,
  p_capacity_left real default null,
  p_query_embedding extensions.halfvec(512) default null,
  p_embedding_model text default null,
  p_attachment_ids uuid[] default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_parent_role text;
  v_user_id uuid;
  v_assistant_id uuid;
begin
  perform private.open_turn(p_conversation_id, p_capacity_left);

  if p_content is null or btrim(p_content) = '' then
    raise exception 'empty_message' using errcode = '22023';
  end if;

  -- A user message follows an assistant message (or starts the conversation).
  if p_parent_id is not null then
    select m.role into v_parent_role
    from public.messages m
    where m.id = p_parent_id and m.conversation_id = p_conversation_id;
    if not found then
      raise exception 'parent_not_found' using errcode = 'P0002';
    end if;
    if v_parent_role <> 'assistant' then
      raise exception 'parent_must_be_assistant' using errcode = '22023';
    end if;
  end if;

  insert into public.messages (conversation_id, parent_id, role, content, status)
  values (p_conversation_id, p_parent_id, 'user', p_content, 'complete')
  returning id into v_user_id;

  perform private.attach_images(v_user_id, p_attachment_ids);

  insert into public.messages (conversation_id, parent_id, role, status)
  values (p_conversation_id, v_user_id, 'assistant', 'pending')
  returning id into v_assistant_id;

  update public.conversations set active_leaf_id = v_assistant_id where id = p_conversation_id;

  return private.turn_context(p_conversation_id, v_user_id, v_assistant_id)
    || jsonb_build_object('memories', case
         when p_query_embedding is null or p_embedding_model is null then '[]'::jsonb
         else private.memory_candidates(p_query_embedding, p_embedding_model, 8)
       end);
end;
$$;
revoke execute on function public.begin_turn(
  uuid, uuid, text, real, extensions.halfvec, text, uuid[])
  from public, anon;
grant execute on function public.begin_turn(
  uuid, uuid, text, real, extensions.halfvec, text, uuid[])
  to authenticated, service_role;
