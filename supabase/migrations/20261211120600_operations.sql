-- NEXUS AI: models, usage and operations (DATABASE_DESIGN §3.6).
-- Usage and audit rows are server-written, so a user calling the Data API cannot forge them.

-- ── model_providers / models ──────────────────────────────────────────────────────────────
-- Admin-editable overrides on top of the typed registry in code.
create table public.model_providers (
  id text primary key check (id ~ '^[a-z][a-z0-9-]{1,31}$'),
  display_name text not null check (char_length(display_name) between 1 and 80),
  enabled boolean not null default true,
  data_policy text not null check (data_policy in ('no_training', 'may_train_free_tier')),
  notes text check (char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger set_updated_at before update on public.model_providers
  for each row execute function private.set_updated_at();

create table public.models (
  id text primary key check (id ~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._/@:-]{1,120}$'),
  provider_id text not null references public.model_providers (id),
  display_name text not null check (char_length(display_name) between 1 and 120),
  context_window integer not null check (context_window > 0),
  max_output_tokens integer check (max_output_tokens > 0),
  capabilities text[] not null default '{}',
  tier text not null check (tier in ('fast', 'balanced', 'reasoning')),
  free_limits jsonb not null default '{}'::jsonb check (jsonb_typeof(free_limits) = 'object'),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index models_provider_idx on public.models (provider_id);

create trigger set_updated_at before update on public.models
  for each row execute function private.set_updated_at();

alter table public.model_providers enable row level security;
create policy "model_providers: read" on public.model_providers
  for select to authenticated using (true);
create policy "model_providers: admins toggle" on public.model_providers
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

alter table public.models enable row level security;
create policy "models: read" on public.models
  for select to authenticated using (true);
create policy "models: admins toggle" on public.models
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));

revoke all on public.model_providers, public.models from anon, authenticated;
grant select on public.model_providers, public.models to authenticated;
grant update (enabled) on public.model_providers, public.models to authenticated;

-- ── model_usage (raw, 30 days) and model_usage_daily (rollup) ─────────────────────────────
create table public.model_usage (
  id bigint generated always as identity primary key,
  -- Null for system work; set to null when the account is deleted (keeps anonymous totals).
  owner_id uuid references auth.users (id) on delete set null,
  provider_id text not null check (char_length(provider_id) between 1 and 32),
  model_id text not null check (char_length(model_id) between 1 and 128),
  purpose text not null check (purpose in (
    'chat', 'title', 'summary', 'memory_extract', 'embed', 'rerank', 'plan', 'verify', 'research'
  )),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  latency_ms integer check (latency_ms >= 0),
  outcome text not null check (outcome in ('ok', 'error', 'rate_limited', 'timeout', 'fallback')),
  fallback_from text check (char_length(fallback_from) between 1 and 128),
  trace_id text check (trace_id ~ '^[0-9a-f]{32}$'),
  created_at timestamptz not null default now()
);

create index model_usage_owner_recent_idx on public.model_usage (owner_id, created_at desc)
  where owner_id is not null;
create index model_usage_created_idx on public.model_usage (created_at);

alter table public.model_usage enable row level security;
create policy "model_usage: read own" on public.model_usage
  for select to authenticated using (owner_id = (select auth.uid()));

create table public.model_usage_daily (
  day date not null,
  provider_id text not null,
  model_id text not null,
  purpose text not null,
  requests integer not null default 0 check (requests >= 0),
  errors integer not null default 0 check (errors >= 0),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  p50_latency_ms integer check (p50_latency_ms >= 0),
  p95_latency_ms integer check (p95_latency_ms >= 0),
  primary key (day, provider_id, model_id, purpose)
);

alter table public.model_usage_daily enable row level security;
create policy "model_usage_daily: admins read" on public.model_usage_daily
  for select to authenticated using ((select private.is_admin()));

revoke all on public.model_usage, public.model_usage_daily from anon, authenticated;
grant select on public.model_usage, public.model_usage_daily to authenticated;

-- ── user_daily_usage (fair-share caps) ────────────────────────────────────────────────────
create table public.user_daily_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null, -- UTC
  messages integer not null default 0 check (messages >= 0),
  tokens bigint not null default 0 check (tokens >= 0),
  web_searches integer not null default 0 check (web_searches >= 0),
  documents_ingested integer not null default 0 check (documents_ingested >= 0),
  primary key (user_id, day)
);

alter table public.user_daily_usage enable row level security;
create policy "user_daily_usage: read own" on public.user_daily_usage
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.user_daily_usage from anon, authenticated;
grant select on public.user_daily_usage to authenticated;

-- ── audit_logs (insert-only, 180 days) ────────────────────────────────────────────────────
create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users (id) on delete set null,
  action text not null check (action ~ '^[a-z]+(\.[a-z_]+)+$' and char_length(action) <= 64),
  target_type text check (char_length(target_type) between 1 and 64),
  target_id text check (char_length(target_id) between 1 and 128),
  ip_hash text check (ip_hash ~ '^[0-9a-f]{64}$'), -- salted hash, never the address
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object' and octet_length(metadata::text) <= 4096),
  created_at timestamptz not null default now()
);

create index audit_logs_actor_recent_idx on public.audit_logs (actor_id, created_at desc)
  where actor_id is not null;
create index audit_logs_created_idx on public.audit_logs (created_at);

alter table public.audit_logs enable row level security;
create policy "audit_logs: read own" on public.audit_logs
  for select to authenticated using (actor_id = (select auth.uid()));

revoke all on public.audit_logs from anon, authenticated;
grant select on public.audit_logs to authenticated;
