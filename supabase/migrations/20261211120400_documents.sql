-- NEXUS AI: documents, retrieval and citations (DATABASE_DESIGN §3.2, §3.4).
-- Row policies follow the design's matrix now. Write grants open up in Phase 6, together with
-- the ingestion API: the server generates storage paths and validates every chunk.

-- ── documents ─────────────────────────────────────────────────────────────────────────────
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  filename text not null check (char_length(filename) between 1 and 255),
  mime_type text not null check (mime_type in (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/markdown',
    'text/csv'
  )),
  size_bytes bigint not null check (size_bytes between 1 and 20971520), -- app cap: 20 MiB
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text check (char_length(storage_path) between 1 and 1024),
  status text not null default 'uploaded'
    check (status in ('uploaded', 'parsing', 'embedding', 'ready', 'failed')),
  error text check (char_length(error) <= 1000),
  parser text check (char_length(parser) between 1 and 64),
  page_count integer check (page_count >= 0),
  chunk_count integer not null default 0 check (chunk_count >= 0),
  token_count integer not null default 0 check (token_count >= 0),
  language text check (language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$'),
  -- Full-text search language (private.text_search_config); 'simple' when none fits.
  fts_config text not null default 'english' check (private.text_search_config(fts_config) is not null),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, sha256), -- re-uploading the same file finds the existing document
  unique (id, owner_id)
);

create index documents_owner_recent_idx on public.documents (owner_id, created_at desc);

create trigger set_updated_at before update on public.documents
  for each row execute function private.set_updated_at();

alter table public.documents enable row level security;
create policy "documents: read own" on public.documents
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "documents: insert own" on public.documents
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "documents: update own" on public.documents
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "documents: delete own" on public.documents
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.documents from anon, authenticated;
grant select, delete on public.documents to authenticated;
grant update (title) on public.documents to authenticated;

-- ── document_chunks ───────────────────────────────────────────────────────────────────────
create table public.document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null,
  owner_id uuid not null default auth.uid(),
  ordinal integer not null check (ordinal >= 0),
  content text not null check (char_length(content) between 1 and 8000),
  token_count integer check (token_count >= 0),
  page_start integer check (page_start >= 1),
  page_end integer check (page_end >= page_start),
  heading_path text check (char_length(heading_path) <= 500),
  char_start integer check (char_start >= 0),
  char_end integer check (char_end >= char_start),
  -- Copied from the document at insert, so the generated column can use it.
  fts_config text not null default 'english' check (private.text_search_config(fts_config) is not null),
  fts tsvector generated always as (to_tsvector(private.text_search_config(fts_config), content)) stored,
  embedding extensions.halfvec(512),
  embedding_model text check (char_length(embedding_model) between 1 and 64),
  created_at timestamptz not null default now(),
  unique (document_id, ordinal),
  unique (id, owner_id),
  foreign key (document_id, owner_id) references public.documents (id, owner_id) on delete cascade
);

create index document_chunks_owner_document_idx on public.document_chunks (owner_id, document_id);
create index document_chunks_fts_idx on public.document_chunks using gin (fts);

alter table public.document_chunks enable row level security;
create policy "document_chunks: read own" on public.document_chunks
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "document_chunks: insert own" on public.document_chunks
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "document_chunks: update own" on public.document_chunks
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "document_chunks: delete own" on public.document_chunks
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.document_chunks from anon, authenticated;
grant select on public.document_chunks to authenticated;

-- ── knowledge bases ───────────────────────────────────────────────────────────────────────
create table public.knowledge_bases (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid,
  name text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (project_id, owner_id) references public.projects (id, owner_id)
    on delete set null (project_id)
);

create index knowledge_bases_owner_idx on public.knowledge_bases (owner_id, updated_at desc);
create index knowledge_bases_project_idx on public.knowledge_bases (project_id) where project_id is not null;

create trigger set_updated_at before update on public.knowledge_bases
  for each row execute function private.set_updated_at();

alter table public.knowledge_bases enable row level security;
create policy "knowledge_bases: read own" on public.knowledge_bases
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "knowledge_bases: insert own" on public.knowledge_bases
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "knowledge_bases: update own" on public.knowledge_bases
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "knowledge_bases: delete own" on public.knowledge_bases
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.knowledge_bases from anon, authenticated;
grant select, delete on public.knowledge_bases to authenticated;
grant insert (id, project_id, name, description) on public.knowledge_bases to authenticated;
grant update (project_id, name, description) on public.knowledge_bases to authenticated;

create table public.knowledge_base_documents (
  knowledge_base_id uuid not null,
  document_id uuid not null,
  owner_id uuid not null default auth.uid(),
  added_at timestamptz not null default now(),
  primary key (knowledge_base_id, document_id),
  -- A knowledge base can only contain its owner's documents.
  foreign key (knowledge_base_id, owner_id) references public.knowledge_bases (id, owner_id)
    on delete cascade,
  foreign key (document_id, owner_id) references public.documents (id, owner_id) on delete cascade
);

create index knowledge_base_documents_document_idx on public.knowledge_base_documents (document_id);
create index knowledge_base_documents_owner_idx on public.knowledge_base_documents (owner_id);

alter table public.knowledge_base_documents enable row level security;
create policy "knowledge_base_documents: read own" on public.knowledge_base_documents
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "knowledge_base_documents: insert own" on public.knowledge_base_documents
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "knowledge_base_documents: delete own" on public.knowledge_base_documents
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.knowledge_base_documents from anon, authenticated;
grant select, delete on public.knowledge_base_documents to authenticated;
grant insert (knowledge_base_id, document_id) on public.knowledge_base_documents to authenticated;

-- ── message_citations ─────────────────────────────────────────────────────────────────────
-- Written only by the server (finalize_turn), and only for sources retrieved in that turn, so
-- neither the model nor a client can invent one.
create table public.message_citations (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  owner_id uuid not null,
  ordinal smallint not null check (ordinal between 1 and 200), -- the [n] marker
  source_type text not null check (source_type in ('chunk', 'web', 'memory')),
  chunk_id uuid,
  url text check (url ~ '^https?://' and char_length(url) <= 2048),
  title text check (char_length(title) <= 500),
  quote text check (char_length(quote) <= 1000),
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (message_id, ordinal),
  foreign key (message_id, owner_id) references public.messages (id, owner_id) on delete cascade,
  foreign key (chunk_id, owner_id) references public.document_chunks (id, owner_id)
    on delete set null (chunk_id)
);

create index message_citations_chunk_idx on public.message_citations (chunk_id) where chunk_id is not null;

alter table public.message_citations enable row level security;
create policy "message_citations: read own" on public.message_citations
  for select to authenticated using (owner_id = (select auth.uid()));

revoke all on public.message_citations from anon, authenticated;
grant select on public.message_citations to authenticated;
