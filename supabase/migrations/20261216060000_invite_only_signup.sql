-- NEXUS AI: invite-only sign-up (Phase 11, task 1; SECURITY §2).
--
-- While NEXUS is invite-only, Supabase Auth asks public.before_user_created_hook before it
-- creates any account (supabase/config.jsonc locally; the hosted project's Authentication →
-- Auth Hooks → Before User Created). An account is created only for an address on the invite
-- list. Accounts that exist already are not affected: the hook runs only before a new one.
-- Auth doesn't run it for an account the owner creates with the admin API or the dashboard
-- (measured on the local stack): creating one is itself the invite. Opening sign-up to
-- everyone means switching the hook off, the owner's decision.

-- ── private.signup_invites: the addresses that may create an account ──────────────────────
-- Kept lower-case and trimmed, so a match doesn't depend on how the provider spells the
-- address. Not reachable through the Data API (the private schema isn't exposed); the owner
-- adds addresses with SQL, or through public.invite_signup with the secret key.
create table private.signup_invites (
  email text primary key
    check (email = lower(btrim(email)) and length(email) between 3 and 320
           and email like '%_@_%'),
  created_at timestamptz not null default now()
);
alter table private.signup_invites enable row level security;
revoke all on table private.signup_invites from public, anon, authenticated, service_role;

-- ── before_user_created_hook: refuse an address that wasn't invited ────────────────────────
-- Supabase Auth runs this as supabase_auth_admin before it creates an account that signs up
-- itself, through GitHub, Google or email. An empty object lets the account be created; an
-- error object refuses it, and Auth answers with its status and message (an OAuth sign-in
-- comes back to /auth/callback with error=access_denied). An address the provider says isn't
-- verified is refused even when invited, so nobody can claim an invited address.
create function public.before_user_created_hook(event jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_email text := lower(btrim(event -> 'user' ->> 'email'));
begin
  if v_email is not null
     and coalesce(event -> 'user' -> 'user_metadata' ->> 'email_verified', '') <> 'false'
     and exists (select 1 from private.signup_invites i where i.email = v_email) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'NEXUS AI is invite-only for now. Ask its owner for an invite.'));
end;
$$;
revoke execute on function public.before_user_created_hook(jsonb) from public, anon,
  authenticated, service_role;
grant usage on schema private to supabase_auth_admin;
grant select on table private.signup_invites to supabase_auth_admin;
grant execute on function public.before_user_created_hook(jsonb) to supabase_auth_admin;
-- Row level security applies to supabase_auth_admin too: it may read the list, nothing else.
create policy "auth reads the invite list" on private.signup_invites
  for select to supabase_auth_admin using (true);

-- ── invite_signup: add an address to the list, with the secret key ────────────────────────
-- For the owner's scripts and the tests. Returns the address as stored; inviting an address
-- twice changes nothing. Only the secret key's role may call it. The writing is done by
-- private.invite_signup, as its owner, since nobody else may write the list.
create function private.invite_signup(p_email text)
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.signup_invites (email) values (lower(btrim(p_email)))
  on conflict (email) do update set email = excluded.email
  returning email;
$$;
revoke execute on function private.invite_signup(text) from public, anon, authenticated;
grant execute on function private.invite_signup(text) to service_role;

create function public.invite_signup(p_email text)
returns text
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.invite_signup(p_email);
$$;
revoke execute on function public.invite_signup(text) from public, anon, authenticated;
grant execute on function public.invite_signup(text) to service_role;
