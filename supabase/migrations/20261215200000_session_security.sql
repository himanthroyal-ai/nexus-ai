-- NEXUS AI: signed-out devices and two-factor sign-in, enforced by the database too
-- (Phase 9, task 3; SECURITY §2).
--
-- An access token stays valid until it expires (an hour), even after its session has been
-- signed out, and a token from the first step of a two-factor sign-in is as valid as any
-- other. So every table also checks, on each query, that the token's session still exists and
-- that it passed the second factor when the user has one.

-- ── private.session_allowed: may this token's session use NEXUS? ──────────────────────────
-- True when the session named by the token exists, belongs to the token's user and has not
-- passed its time limit, and the token has passed the second factor (aal2) or the user has no
-- verified factor. Runs as its owner, since users can't read Auth's tables; it looks only at
-- the caller's own session and factors.
create function private.session_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
           select 1 from auth.sessions s
           where s.id = nullif((select auth.jwt()) ->> 'session_id', '')::uuid
             and s.user_id = (select auth.uid())
             and (s.not_after is null or s.not_after > now()))
     and (coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
          or not exists (
            select 1 from auth.mfa_factors f
            where f.user_id = (select auth.uid()) and f.status = 'verified'));
$$;
revoke execute on function private.session_allowed() from public;
grant execute on function private.session_allowed() to authenticated;

-- ── Every table and the file store: only an allowed session ───────────────────────────────
-- Restrictive, so it applies on top of each table's own policies, for every command. The
-- (select …) runs the check once per query, not once per row.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'agent_runs', 'attachments', 'audit_logs', 'conversations', 'document_chunks', 'documents',
    'knowledge_base_documents', 'knowledge_bases', 'memory_items', 'message_attachments',
    'message_citations', 'message_feedback', 'messages', 'model_providers', 'model_usage',
    'model_usage_daily', 'models', 'profiles', 'projects', 'tool_definitions', 'tool_executions',
    'user_daily_usage', 'user_preferences']
  loop
    execute format(
      'create policy "signed-in session only" on public.%I as restrictive for all '
      'to authenticated using ((select private.session_allowed())) '
      'with check ((select private.session_allowed()))', v_table);
  end loop;
end $$;

create policy "nexus: signed-in session only" on storage.objects
  as restrictive for all to authenticated
  using ((select private.session_allowed()))
  with check ((select private.session_allowed()));

-- ── session_ok: the same check, for the API ───────────────────────────────────────────────
-- Asked before an action the API carries out with its own key (deleting the account), where
-- the policies above don't apply.
create function public.session_ok()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.session_allowed();
$$;
revoke execute on function public.session_ok() from public, anon;
grant execute on function public.session_ok() to authenticated;

-- ── my_sessions: the devices signed in to this account ────────────────────────────────────
-- [{id, created_at, last_active_at, user_agent, current}], this device first, then the most
-- recently active. Addresses are left out. Empty for a session that is not allowed. The
-- reading is done by private.my_sessions, as its owner (users can't read Auth's tables), for
-- auth.uid() only.
create function private.my_sessions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', s.id,
             'created_at', s.created_at,
             'last_active_at', s.last_active_at,
             'user_agent', s.user_agent,
             'current', s.current)
           order by s.current desc, s.last_active_at desc nulls last, s.id), '[]'::jsonb)
  from (
    select x.id, x.created_at,
           coalesce(x.refreshed_at at time zone 'utc', x.updated_at, x.created_at)
             as last_active_at,
           left(x.user_agent, 300) as user_agent,
           x.id = nullif((select auth.jwt()) ->> 'session_id', '')::uuid as current
    from auth.sessions x
    where x.user_id = (select auth.uid())
      and (x.not_after is null or x.not_after > now())
      and (select private.session_allowed())
    order by x.id = nullif((select auth.jwt()) ->> 'session_id', '')::uuid desc,
             coalesce(x.refreshed_at at time zone 'utc', x.updated_at, x.created_at) desc
               nulls last
    limit 50
  ) s;
$$;
revoke execute on function private.my_sessions() from public;
grant execute on function private.my_sessions() to authenticated;

create function public.my_sessions()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_sessions();
$$;
revoke execute on function public.my_sessions() from public, anon;
grant execute on function public.my_sessions() to authenticated;

-- ── custom_access_token_hook: say in the token whether a second factor is set up ──────────
-- Supabase Auth runs this for every token it issues (sign-in, refresh, second factor), as
-- supabase_auth_admin; supabase/config.jsonc and the hosted project's Auth Hooks name it.
-- The API refuses a token without the claim, and one with `mfa_enrolled: true` that has not
-- passed the second factor, before doing anything else.
create function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
begin
  v_claims := jsonb_set(v_claims, '{mfa_enrolled}', to_jsonb(exists (
    select 1 from auth.mfa_factors f
    where f.user_id = (event ->> 'user_id')::uuid and f.status = 'verified')));
  return jsonb_set(event, '{claims}', v_claims);
end;
$$;
revoke execute on function public.custom_access_token_hook(jsonb) from public, anon,
  authenticated, service_role;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
