# NEXUS AI — Operations runbook

How the live site is run (Phase 11). Phase 12 extends this into the full operations runbook. Every
step stays on free plans: if a screen asks for a card or offers an upgrade, stop.

## 1. Where things are

| What | Where |
|---|---|
| The site and its API | `https://nexus-ai.nexus-ai-assistant.workers.dev`, one Cloudflare Worker (`nexus-ai`) |
| Database, sign-in, files | Supabase project `nexus-ai` (ref `czhhehcdnnzwtqgardas`), Singapore, organization "NEXUS AI", Free plan |
| Deploys, backups | GitHub Actions in `himanthroyal-ai/nexus-ai`: `ci.yml` (job "Deploy to production"), `backup.yml` |

## 2. Settings and secrets

Nothing secret is in the repository. Each value lives in exactly one place:

| Name | Kind | Where it lives | Used by |
|---|---|---|---|
| `SUPABASE_SECRET_KEY` | secret | Worker secret (Cloudflare) | the API's system calls |
| `TURNSTILE_SECRET_KEY` | secret | Worker secret | onboarding's human check |
| `GROQ_API_KEY` | secret | Worker secret | the chat models |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | public | GitHub variables, passed at each deploy | the Worker |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `BACKUP_AGE_RECIPIENT` | public | GitHub variables | the release build, deploys, backups |
| `CLOUDFLARE_API_TOKEN` | secret | GitHub secret | deploys only (a token for this alone) |
| `SUPABASE_DB_URL` | secret | GitHub secret | migrations and backups |
| GitHub sign-in client secret (and Google's, if added) | secret | Supabase dashboard, Authentication → Providers | sign-in |
| The backup key (age private key) | secret | with the owner only, never on GitHub | restoring a backup |

To replace a Worker secret: `pnpm --filter @nexus/api exec wrangler secret put NAME`, then paste
the value when asked (it isn't shown). A GitHub secret: Settings → Secrets and variables → Actions.

## 3. Deploying

Every push to `main` deploys once CI passes: migrations first (they only add), then the build,
which refuses any setting that isn't the hosted project's (`apps/web/scripts/release-guard.ts`),
then the Worker, then the smoke tests (`pnpm e2e:smoke`, read-only). A failed smoke test leaves
the new version live and the job red: roll back as below.

**Rolling back the Worker:** Cloudflare dashboard → Workers & Pages → `nexus-ai` → Deployments →
the previous version → Rollback. Or `pnpm --filter @nexus/api exec wrangler rollback`. A migration
is never rolled back; a fix goes forward as a new one.

## 4. Inviting someone

Sign-up is invite-only (SECURITY §2). In the Supabase dashboard → SQL Editor:

```sql
select public.invite_signup('their.address@example.com');
```

They can then sign in with GitHub, using that address on their GitHub account (Google too, once
added: §7). To see the list:
`select email, created_at from private.signup_invites order by created_at;` To withdraw an invite
that hasn't been used: `delete from private.signup_invites where email = '…';` (an account that
exists stays; ban it in Authentication → Users).

**Opening sign-up to everyone** is the owner's decision, after the Terms and Privacy drafts are
reviewed: Authentication → Auth Hooks → Before User Created → off.

## 5. Restoring a backup

The nightly job keeps 14 days of encrypted dumps (Actions → "Nightly database backup" → a run →
Artifacts → `database-backup`). With the backup key saved as `backup-key.txt`:

```sh
gh run download <run-id> --repo himanthroyal-ai/nexus-ai --name database-backup --dir restore
age --decrypt --identity backup-key.txt restore/nexus-db-YYYY-MM-DD.tar.gz.age | tar -xzf - -C restore
```

Into an empty Supabase project (its connection string from Connect → Session pooler):

```sh
psql "$TARGET_DB_URL" --single-transaction --variable ON_ERROR_STOP=1 \
  --file restore/roles.sql --file restore/schema.sql \
  --command 'SET session_replication_role = replica' --file restore/data.sql \
  --command 'SET session_replication_role = origin' --file restore/managed.sql
```

`managed.sql` puts back what our migrations add inside Supabase's own auth and storage schemas,
which `supabase db dump` leaves out: the trigger that gives each new account its profile, and the
policies that keep uploaded files private. Without it, new sign-ups would get no profile.

Then switch the hooks on and set Auth as in §6, and point the Worker's settings at the new project.
Files in Storage are not in the dump.

## 6. The hosted project's Auth settings

Set once through the Management API (Phase 11, task 4); check them after any change in the
dashboard:

- Site URL `https://nexus-ai.nexus-ai-assistant.workers.dev`; redirect URLs exactly
  `https://nexus-ai.nexus-ai-assistant.workers.dev/auth/callback`.
- Providers: GitHub on; Google off until §7 is done; Email, Phone and anonymous sign-ins off.
  The sign-in page shows only the providers switched on here.
- Hooks: Customize Access Token → `public.custom_access_token_hook`; Before User Created →
  `public.before_user_created_hook`. Without the first, the API refuses every sign-in with 503
  (`auth_hook_missing`), on purpose.
- Refresh token rotation on (reuse interval 10 s); two-factor with an authenticator app on, by phone
  off.
- Legacy API keys (`anon`, `service_role`) disabled: only `sb_publishable_…` and `sb_secret_…` work.
- The legacy HS256 JWT secret revoked (2026-12-16): Supabase trusts only the ES256 signing key, so a token signed with the old secret is refused (`PGRST301`). A new project should revoke it as soon as no token signed with it is in use. The Management API's `/postgrest` answer carries that secret: read only the fields you need from it.

## 7. Adding Google sign-in later

Left out at launch (2026-12-16). It is free and needs no card: skip any "free trial" Google offers.

1. https://console.cloud.google.com/ → project picker → **New project** `NEXUS AI` → select it.
2. https://console.cloud.google.com/auth/overview → **Get started**: app name `NEXUS AI`, support
   and contact email the owner's, audience **External**. Then **Audience → Publish app** (only
   name and email are asked for, so Google needs no review).
3. **Clients → Create client**: Web application, name `NEXUS AI`, one authorized redirect URI:
   `https://czhhehcdnnzwtqgardas.supabase.co/auth/v1/callback`. The secret is shown once.
4. Supabase → Authentication → Sign In / Providers → Google: on, the Client ID and secret pasted
   there (never anywhere else), every other switch left as it is.
5. Check: `auth/v1/settings` lists `google: true`, the sign-in page shows "Continue with Google",
   and an invited Google address signs in.
