-- NEXUS AI: long-term memory (DATABASE_DESIGN §3.3).
-- Users can list, edit, pin and delete every row. Contradictions are resolved by superseding.
-- What may be stored is decided by the memory policy in code before insert.

create table public.memory_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('preference', 'fact', 'episodic', 'instruction')),
  content text not null check (char_length(content) between 1 and 500),
  -- EmbeddingGemma 2 at 512 dimensions, 16-bit (DATABASE_DESIGN §3.4 "Embedding standard").
  embedding extensions.halfvec(512),
  embedding_model text check (char_length(embedding_model) between 1 and 64),
  importance real not null default 0.5 check (importance between 0 and 1),
  confidence real not null default 0.5 check (confidence between 0 and 1),
  source_conversation_id uuid,
  source_message_id uuid,
  pinned boolean not null default false,
  access_count integer not null default 0 check (access_count >= 0),
  last_accessed_at timestamptz,
  expires_at timestamptz,
  superseded_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  check (superseded_by is distinct from id),
  -- Sources and successors must belong to the same owner; deleting them keeps the memory.
  foreign key (source_conversation_id, owner_id) references public.conversations (id, owner_id)
    on delete set null (source_conversation_id),
  foreign key (source_message_id, owner_id) references public.messages (id, owner_id)
    on delete set null (source_message_id),
  foreign key (superseded_by, owner_id) references public.memory_items (id, owner_id)
    on delete set null (superseded_by)
);

create index memory_items_owner_kind_idx on public.memory_items (owner_id, kind);
create index memory_items_source_conversation_idx on public.memory_items (source_conversation_id)
  where source_conversation_id is not null;
create index memory_items_source_message_idx on public.memory_items (source_message_id)
  where source_message_id is not null;
create index memory_items_superseded_by_idx on public.memory_items (superseded_by)
  where superseded_by is not null;
create index memory_items_expires_idx on public.memory_items (expires_at) where expires_at is not null;

create trigger set_updated_at before update on public.memory_items
  for each row execute function private.set_updated_at();

alter table public.memory_items enable row level security;
create policy "memory_items: read own" on public.memory_items
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "memory_items: insert own" on public.memory_items
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "memory_items: update own" on public.memory_items
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "memory_items: delete own" on public.memory_items
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.memory_items from anon, authenticated;
grant select, delete on public.memory_items to authenticated;
grant insert (
  id, kind, content, embedding, embedding_model, importance, confidence, source_conversation_id,
  source_message_id, pinned, expires_at
) on public.memory_items to authenticated;
grant update (
  kind, content, embedding, embedding_model, importance, confidence, pinned, access_count,
  last_accessed_at, expires_at, superseded_by
) on public.memory_items to authenticated;
