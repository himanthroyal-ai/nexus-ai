-- NEXUS AI: identity and personalization (DATABASE_DESIGN §3.1).

-- ── profiles ──────────────────────────────────────────────────────────────────────────────
-- Created by trigger on signup. Age, terms and onboarding columns are written only by the
-- server (complete_onboarding, after the API has verified Turnstile); users may edit the rest.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 80),
  avatar_url text check (avatar_url ~ '^https://' and char_length(avatar_url) <= 2048),
  -- An IANA name such as Asia/Kolkata. Only the shape is checked here: users can write this
  -- column directly, so code that uses it must fall back to UTC for an unknown zone.
  timezone text check (
    char_length(timezone) <= 64 and timezone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$'
  ),
  onboarded_at timestamptz,
  age_confirmed_at timestamptz,
  terms_accepted_at timestamptz,
  terms_version text check (char_length(terms_version) between 1 and 32),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger set_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();

alter table public.profiles enable row level security;
create policy "profiles: read own" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, avatar_url, timezone) on public.profiles to authenticated;

-- ── user_preferences ──────────────────────────────────────────────────────────────────────
create table public.user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  custom_instructions text not null default '' check (char_length(custom_instructions) <= 4000),
  response_style text not null default 'balanced'
    check (response_style in ('balanced', 'concise', 'detailed')),
  -- BCP-47 language tag, e.g. en, hi, pt-BR.
  preferred_language text not null default 'en'
    check (preferred_language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$'),
  default_model text not null default 'auto' check (char_length(default_model) between 1 and 128),
  memory_enabled boolean not null default true,
  memory_auto_extract boolean not null default true,
  web_search_default boolean not null default false,
  -- Providers whose free tier may train on prompts (Gemini). Off unless the user opts in;
  -- even then they never receive private context (ADR-016).
  allow_training_providers boolean not null default false,
  theme text not null default 'system' check (theme in ('system', 'dark', 'light')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger set_updated_at before update on public.user_preferences
  for each row execute function private.set_updated_at();

alter table public.user_preferences enable row level security;
create policy "user_preferences: read own" on public.user_preferences
  for select to authenticated using (user_id = (select auth.uid()));
create policy "user_preferences: update own" on public.user_preferences
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.user_preferences from anon, authenticated;
grant select on public.user_preferences to authenticated;
grant update (
  custom_instructions, response_style, preferred_language, default_model, memory_enabled,
  memory_auto_extract, web_search_default, allow_training_providers, theme
) on public.user_preferences to authenticated;

-- ── projects ──────────────────────────────────────────────────────────────────────────────
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 2000),
  instructions text check (char_length(instructions) <= 4000),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);

create index projects_owner_recent_idx on public.projects (owner_id, updated_at desc);

create trigger set_updated_at before update on public.projects
  for each row execute function private.set_updated_at();

alter table public.projects enable row level security;
create policy "projects: read own" on public.projects
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "projects: insert own" on public.projects
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "projects: update own" on public.projects
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "projects: delete own" on public.projects
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.projects from anon, authenticated;
grant select, delete on public.projects to authenticated;
grant insert (id, name, description, instructions, archived_at) on public.projects to authenticated;
grant update (name, description, instructions, archived_at) on public.projects to authenticated;

-- ── signup: create the profile and default preferences ────────────────────────────────────
-- GitHub sends full_name/name/user_name and avatar_url; Google sends full_name/name and
-- avatar_url/picture. Only https avatars are kept.
create function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  name text := nullif(btrim(coalesce(meta ->> 'full_name', meta ->> 'name', meta ->> 'user_name', '')), '');
  avatar text := coalesce(meta ->> 'avatar_url', meta ->> 'picture');
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    left(name, 80),
    case when avatar ~ '^https://' and char_length(avatar) <= 2048 then avatar end
  );
  insert into public.user_preferences (user_id) values (new.id);
  return new;
end;
$$;
revoke execute on function private.handle_new_user() from public;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ── onboarding (system RPC) ───────────────────────────────────────────────────────────────
-- Called by the API with the secret key after it has verified the user's JWT and Turnstile.
-- Records the 18+ confirmation and accepted terms; the API refuses chat until both are set.
create function public.complete_onboarding(
  p_owner_id uuid,
  p_terms_version text,
  p_display_name text default null,
  p_timezone text default null
)
returns public.profiles
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result public.profiles;
begin
  update public.profiles
  set age_confirmed_at = coalesce(age_confirmed_at, now()),
      terms_accepted_at = now(),
      terms_version = p_terms_version,
      onboarded_at = coalesce(onboarded_at, now()),
      display_name = coalesce(nullif(btrim(p_display_name), ''), display_name),
      timezone = coalesce(p_timezone, timezone)
  where id = p_owner_id
  returning * into result;

  if not found then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;

  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (p_owner_id, 'account.onboard', 'profile', p_owner_id::text,
          jsonb_build_object('terms_version', p_terms_version));

  return result;
end;
$$;
revoke execute on function public.complete_onboarding(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.complete_onboarding(uuid, text, text, text) to service_role;
