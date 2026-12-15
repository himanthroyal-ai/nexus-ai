-- NEXUS AI: the admin page (Phase 9, task 7; ARCHITECTURE §7, SECURITY §2).
-- An administrator is a user whose verified token says app_metadata.role = 'admin'
-- (private.is_admin); only the secret key can set that. The API checks it too, from the same
-- token: every rule here holds even for a call made straight to the Data API.

-- ── model_switches: models an administrator has turned off, or on again ───────────────────
-- The models themselves are the registry in code (apps/api/src/providers); a row here only
-- says whether one may be used. No row: on. Routing reads the switches at the start of each
-- turn, and the model picker lists a switched-off model as unavailable.
create table public.model_switches (
  model_id text primary key check (model_id ~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._/@:-]{1,120}$'),
  enabled boolean not null,
  -- Who switched it last, and when: set by the trigger below, whatever the client sends.
  changed_by uuid references auth.users (id) on delete set null,
  changed_at timestamptz not null default now()
);

alter table public.model_switches enable row level security;
-- Anyone signed in may read them: the router needs them for every turn, and which models are
-- off shows in the model picker anyway.
create policy "model_switches: read" on public.model_switches
  for select to authenticated using (true);
create policy "model_switches: admins add" on public.model_switches
  for insert to authenticated with check ((select private.is_admin()));
create policy "model_switches: admins change" on public.model_switches
  for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
-- As on every table (20261215200000_session_security.sql).
create policy "signed-in session only" on public.model_switches
  as restrictive for all to authenticated
  using ((select private.session_allowed()))
  with check ((select private.session_allowed()));

revoke all on public.model_switches from anon, authenticated;
grant select, insert, update (enabled) on public.model_switches to authenticated;

-- Who and when come from the session, never from the request.
create function private.stamp_model_switch()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.changed_by := (select auth.uid());
  new.changed_at := now();
  return new;
end;
$$;
revoke execute on function private.stamp_model_switch() from public;

create trigger stamp_model_switch before insert or update on public.model_switches
  for each row execute function private.stamp_model_switch();

-- Every switch is in the audit log. Runs as its owner: the log is written by the server only.
create function private.audit_model_switch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (new.changed_by, 'admin.model_switch', 'model', new.model_id,
          jsonb_build_object('enabled', new.enabled));
  return null;
end;
$$;
revoke execute on function private.audit_model_switch() from public;

create trigger audit_model_switch after insert or update on public.model_switches
  for each row execute function private.audit_model_switch();

-- ── switch_model: turns a model on or off (administrators only) ───────────────────────────
-- Runs as the caller, so the policies above decide: anyone else's call fails with 42501. The
-- API checks first that the model is in the registry, and that one stays on.
create function public.switch_model(p_model_id text, p_enabled boolean)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.model_switches (model_id, enabled)
  values (p_model_id, p_enabled)
  on conflict (model_id) do update set enabled = excluded.enabled;
$$;
revoke execute on function public.switch_model(text, boolean) from public, anon;
grant execute on function public.switch_model(text, boolean) to authenticated;

-- ── private.require_admin: refuses anyone but a signed-in administrator ───────────────────
-- For the functions below, which run as their owner to read every user's model calls and the
-- database's size: policies being bypassed there, they check the caller themselves.
create function private.require_admin()
returns void
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if not coalesce((select private.is_admin()), false)
     or not coalesce((select private.session_allowed()), false) then
    raise exception 'admin_only' using errcode = '42501';
  end if;
end;
$$;
revoke execute on function private.require_admin() from public;
grant execute on function private.require_admin() to authenticated;

-- ── admin_model_stats: each model's calls over the last days ──────────────────────────────
-- From the raw calls (kept 30 days), so the percentiles are exact over the whole span:
-- [{provider_id, model_id, requests, errors, p50_latency_ms, p95_latency_ms}], busiest first.
-- As rollup_usage counts them: errors are calls that failed (an outage, a limit or a timeout);
-- latencies are those of calls that answered. p_days is clamped to 1–30. Only totals leave:
-- no user, message or trace. The private function runs as its owner, to read every user's
-- calls; the public one, which the API calls, runs as the caller.
create function private.admin_model_stats(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz :=
    now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30));
  v_stats jsonb;
begin
  perform private.require_admin();
  select coalesce(jsonb_agg(s order by s.requests desc, s.provider_id, s.model_id), '[]'::jsonb)
  into v_stats
  from (
    select u.provider_id,
           u.model_id,
           count(*) as requests,
           count(*) filter (where u.outcome in ('error', 'rate_limited', 'timeout')) as errors,
           percentile_disc(0.5) within group (order by u.latency_ms)
             filter (where u.outcome in ('ok', 'fallback')) as p50_latency_ms,
           percentile_disc(0.95) within group (order by u.latency_ms)
             filter (where u.outcome in ('ok', 'fallback')) as p95_latency_ms
    from public.model_usage u
    where u.created_at >= v_since
    group by u.provider_id, u.model_id
  ) s;
  return v_stats;
end;
$$;
revoke execute on function private.admin_model_stats(integer) from public;
grant execute on function private.admin_model_stats(integer) to authenticated;

create function public.admin_model_stats(p_days integer default 7)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.admin_model_stats(p_days);
$$;
revoke execute on function public.admin_model_stats(integer) from public, anon, service_role;
grant execute on function public.admin_model_stats(integer) to authenticated;

-- ── admin_database_size: the database's size in bytes ─────────────────────────────────────
-- Against the free plan's 500 MB. The files in Storage count separately (1 GB).
create function private.admin_database_size()
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_admin();
  return pg_catalog.pg_database_size(pg_catalog.current_database());
end;
$$;
revoke execute on function private.admin_database_size() from public;
grant execute on function private.admin_database_size() to authenticated;

create function public.admin_database_size()
returns bigint
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.admin_database_size();
$$;
revoke execute on function public.admin_database_size() from public, anon, service_role;
grant execute on function public.admin_database_size() to authenticated;
