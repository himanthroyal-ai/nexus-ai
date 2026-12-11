-- NEXUS AI: storage buckets (DATABASE_DESIGN §6).
-- Both buckets are private. Paths start with the owner's id: {owner_id}/{document_or_message_id}/…
-- There are no insert or update policies: uploads go only through short-lived signed upload
-- URLs that the API issues after validating the file. Users can read and delete their own files.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('documents', 'documents', false, 20971520, array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/markdown',
    'text/csv'
  ]),
  ('attachments', 'attachments', false, 10485760, array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif'
  ])
on conflict (id) do nothing;

create policy "nexus: read own files" on storage.objects
  for select to authenticated
  using (
    bucket_id in ('documents', 'attachments')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "nexus: delete own files" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('documents', 'attachments')
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
