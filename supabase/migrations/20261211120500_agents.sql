-- NEXUS AI: agents and tools (DATABASE_DESIGN §3.5).
-- Runs persist so a run can pause for the user's approval and resume in a later request.
-- Runs and tool executions are written by the server; users read their own.

-- ── tool_definitions ──────────────────────────────────────────────────────────────────────
-- A mirror of the tool registry in code (the source of truth), for admin enable/disable and
-- analytics. Readable by every signed-in user.
create table public.tool_definitions (
  id text primary key check (id ~ '^[a-z][a-z0-9_]{1,63}$'),
  version integer not null default 1 check (version >= 1),
  description text not null check (char_length(description) between 1 and 2000),
  input_schema jsonb not null default '{}'::jsonb check (jsonb_typeof(input_schema) = 'object'),
  permission text not null check (permission in ('read_only', 'external_read', 'consequential')),
  requires_approval boolean not null default false,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Consequential tools always ask the user first.
  check (permission <> 'consequential' or requires_approval)
);

create trigger set_updated_at before update on public.tool_definitions
  for each row execute function private.set_updated_at();

alter table public.tool_definitions enable row level security;
create policy "tool_definitions: read" on public.tool_definitions
  for select to authenticated using (true);
create policy "tool_definitions: admins toggle" on public.tool_definitions
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

revoke all on public.tool_definitions from anon, authenticated;
grant select on public.tool_definitions to authenticated;
grant update (enabled) on public.tool_definitions to authenticated;

-- ── agent_runs ────────────────────────────────────────────────────────────────────────────
create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  conversation_id uuid not null,
  message_id uuid,
  goal text not null check (char_length(goal) between 1 and 4000),
  plan jsonb check (plan is null or jsonb_typeof(plan) in ('object', 'array')),
  status text not null default 'planning'
    check (status in ('planning', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
  iterations integer not null default 0 check (iterations >= 0),
  max_iterations integer not null default 8 check (max_iterations between 1 and 50),
  trace_id text check (trace_id ~ '^[0-9a-f]{32}$'),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (conversation_id, owner_id) references public.conversations (id, owner_id)
    on delete cascade,
  foreign key (message_id, owner_id) references public.messages (id, owner_id)
    on delete set null (message_id)
);

create index agent_runs_owner_recent_idx on public.agent_runs (owner_id, created_at desc);
create index agent_runs_conversation_idx on public.agent_runs (conversation_id);
create index agent_runs_message_idx on public.agent_runs (message_id) where message_id is not null;

create trigger set_updated_at before update on public.agent_runs
  for each row execute function private.set_updated_at();

alter table public.agent_runs enable row level security;
create policy "agent_runs: read own" on public.agent_runs
  for select to authenticated using (owner_id = (select auth.uid()));

revoke all on public.agent_runs from anon, authenticated;
grant select on public.agent_runs to authenticated;

-- ── tool_executions ───────────────────────────────────────────────────────────────────────
create table public.tool_executions (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  owner_id uuid not null,
  tool_id text not null references public.tool_definitions (id),
  step integer not null check (step >= 0),
  input jsonb not null default '{}'::jsonb, -- redacted before storing
  output jsonb check (output is null or octet_length(output::text) <= 16384), -- truncated
  status text not null default 'running'
    check (status in ('awaiting_approval', 'running', 'succeeded', 'failed', 'denied', 'timeout')),
  error text check (char_length(error) <= 2000),
  approved_at timestamptz,
  latency_ms integer check (latency_ms >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (run_id, step),
  foreign key (run_id, owner_id) references public.agent_runs (id, owner_id) on delete cascade
);

create index tool_executions_tool_idx on public.tool_executions (tool_id);

create trigger set_updated_at before update on public.tool_executions
  for each row execute function private.set_updated_at();

alter table public.tool_executions enable row level security;
create policy "tool_executions: read own" on public.tool_executions
  for select to authenticated using (owner_id = (select auth.uid()));

revoke all on public.tool_executions from anon, authenticated;
grant select on public.tool_executions to authenticated;
