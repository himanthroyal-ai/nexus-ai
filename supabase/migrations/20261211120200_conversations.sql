-- NEXUS AI: conversations (DATABASE_DESIGN §3.2).
-- Messages form a tree: editing creates a sibling user message, regenerating a sibling
-- assistant message. The visible thread is the path from conversations.active_leaf_id to the root.

-- ── conversations ─────────────────────────────────────────────────────────────────────────
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid,
  title text not null default '' check (char_length(title) <= 200),
  pinned boolean not null default false,
  archived_at timestamptz,
  active_leaf_id uuid,
  -- Rolling summary, written by the server.
  summary text check (char_length(summary) <= 20000),
  summary_through_id uuid,
  summary_token_count integer not null default 0 check (summary_token_count >= 0),
  model_preference text check (char_length(model_preference) between 1 and 128),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  -- A conversation can only join a project of the same owner. Deleting the project keeps it.
  foreign key (project_id, owner_id) references public.projects (id, owner_id)
    on delete set null (project_id)
);

create index conversations_sidebar_idx on public.conversations (owner_id, pinned desc, updated_at desc);
create index conversations_project_idx on public.conversations (project_id) where project_id is not null;
create index conversations_title_trgm_idx on public.conversations using gin (title extensions.gin_trgm_ops);

create trigger set_updated_at before update on public.conversations
  for each row execute function private.set_updated_at();

alter table public.conversations enable row level security;
create policy "conversations: read own" on public.conversations
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "conversations: insert own" on public.conversations
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "conversations: update own" on public.conversations
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "conversations: delete own" on public.conversations
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.conversations from anon, authenticated;
grant select, delete on public.conversations to authenticated;
grant insert (id, project_id, title, pinned, model_preference) on public.conversations to authenticated;
grant update (project_id, title, pinned, archived_at, active_leaf_id, model_preference)
  on public.conversations to authenticated;

-- ── messages ──────────────────────────────────────────────────────────────────────────────
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  owner_id uuid not null default auth.uid(),
  parent_id uuid,
  role text not null check (role in ('user', 'assistant', 'tool', 'system')),
  content text not null default '' check (char_length(content) <= 100000),
  parts jsonb not null default '[]'::jsonb
    check (jsonb_typeof(parts) = 'array' and octet_length(parts::text) <= 65536),
  status text not null default 'complete'
    check (status in ('pending', 'streaming', 'complete', 'error', 'cancelled')),
  error_code text check (char_length(error_code) between 1 and 64),
  provider text check (char_length(provider) between 1 and 64),
  model text check (char_length(model) between 1 and 128),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  latency_ms integer check (latency_ms >= 0),
  trace_id text check (trace_id ~ '^[0-9a-f]{32}$'),
  -- Verification results shown as answer badges.
  checks jsonb check (checks is null or jsonb_typeof(checks) = 'object'),
  -- Chat search. 'simple' (no stemming) works for every language.
  fts tsvector generated always as (to_tsvector('simple'::regconfig, content)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  unique (id, conversation_id),
  foreign key (conversation_id, owner_id) references public.conversations (id, owner_id)
    on delete cascade,
  -- The parent must be in the same conversation.
  foreign key (parent_id, conversation_id) references public.messages (id, conversation_id)
    on delete cascade,
  check (parent_id is distinct from id)
);

create index messages_conversation_idx on public.messages (conversation_id, created_at);
create index messages_parent_idx on public.messages (parent_id) where parent_id is not null;
create index messages_fts_idx on public.messages using gin (fts);

create trigger set_updated_at before update on public.messages
  for each row execute function private.set_updated_at();

alter table public.messages enable row level security;
create policy "messages: read own" on public.messages
  for select to authenticated using (owner_id = (select auth.uid()));
-- A user (or their turn runner, which calls begin_turn with their token) may add their own
-- messages and empty answer placeholders. Answer text, tool results and system messages are
-- written only by the server, so a client calling the Data API cannot forge an answer or slip
-- a system prompt into its history (SECURITY §6, instruction hierarchy).
create policy "messages: insert own" on public.messages
  for insert to authenticated with check (
    owner_id = (select auth.uid())
    and (
      (role = 'user' and status = 'complete')
      or (role = 'assistant' and status = 'pending' and content = '' and parts = '[]'::jsonb)
    )
  );
-- The only change a user may make: stop an unfinished answer.
create policy "messages: cancel own unfinished" on public.messages
  for update to authenticated
  using (owner_id = (select auth.uid()) and status in ('pending', 'streaming'))
  with check (owner_id = (select auth.uid()) and status = 'cancelled');

revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;
grant insert (id, conversation_id, parent_id, role, content, parts, status) on public.messages to authenticated;
grant update (status) on public.messages to authenticated;
-- No delete grant: messages go with their conversation (cascade), which keeps the tree whole.

-- The active leaf and the summary boundary must be messages of the same conversation.
alter table public.conversations
  add constraint conversations_active_leaf_fkey
    foreign key (active_leaf_id, id) references public.messages (id, conversation_id)
    on delete set null (active_leaf_id),
  add constraint conversations_summary_through_fkey
    foreign key (summary_through_id, id) references public.messages (id, conversation_id)
    on delete set null (summary_through_id);

-- ── message_feedback ──────────────────────────────────────────────────────────────────────
create table public.message_feedback (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  owner_id uuid not null default auth.uid(),
  rating smallint not null check (rating in (-1, 1)),
  reason text check (reason in ('incorrect', 'unhelpful', 'unsafe', 'bad_citation', 'other')),
  comment text check (char_length(comment) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (message_id, owner_id),
  foreign key (message_id, owner_id) references public.messages (id, owner_id) on delete cascade
);

create trigger set_updated_at before update on public.message_feedback
  for each row execute function private.set_updated_at();

alter table public.message_feedback enable row level security;
create policy "message_feedback: read own" on public.message_feedback
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "message_feedback: insert own" on public.message_feedback
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "message_feedback: update own" on public.message_feedback
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "message_feedback: delete own" on public.message_feedback
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.message_feedback from anon, authenticated;
grant select, delete on public.message_feedback to authenticated;
grant insert (message_id, rating, reason, comment) on public.message_feedback to authenticated;
grant update (rating, reason, comment) on public.message_feedback to authenticated;
