# NEXUS AI — Operations runbook

How the live site is run (Phase 11; the full runbook since Phase 12). Every step stays on free
plans: if a screen asks for a card or offers an upgrade, stop.

**Contents:** 1 Where things are · 2 Settings and secrets · 3 Deploying · 4 Who can sign up ·
5 Restoring a backup · 6 The hosted project's Auth settings · 7 Google sign-in ·
8 Routine checks · 9 Watching the free allowances · 10 Reading the logs · 11 When a provider or
an allowance runs out · 12 Keys and tokens: expiry and rotation

## 1. Where things are

| What | Where |
|---|---|
| The site and its API | `https://nexus-ai.nexus-ai-assistant.workers.dev`, one Cloudflare Worker (`nexus-ai`) |
| Database, sign-in, files | Supabase project `nexus-ai` (ref `czhhehcdnnzwtqgardas`), Singapore, organization "NEXUS AI", Free plan |
| Deploys | GitHub Actions in `himanthroyal-ai/nexus-ai` (public): `ci.yml`, job "Deploy to production" |
| Backups | GitHub Actions in `himanthroyal-ai/nexus-ai-backups` (private): `backup.yml`. It checks out nexus-ai's `main`, so it is kept here, where its artifacts can't be downloaded by the public |

## 2. Settings and secrets

Nothing secret is in the repository. Each value lives in exactly one place:

| Name | Kind | Where it lives | Used by |
|---|---|---|---|
| `SUPABASE_SECRET_KEY` | secret | Worker secret (Cloudflare) | the API's system calls |
| `TURNSTILE_SECRET_KEY` | secret | Worker secret | onboarding's human check |
| `GROQ_API_KEY` | secret | Worker secret | the chat models |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | public | GitHub variables, passed at each deploy | the Worker |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `CLOUDFLARE_ACCOUNT_ID` | public | GitHub variables (nexus-ai) | the release build, deploys |
| `BACKUP_AGE_RECIPIENT` | public | GitHub variable (nexus-ai-backups) | backups |
| `CLOUDFLARE_API_TOKEN` | secret | GitHub secret | deploys only (a token for this alone) |
| `SUPABASE_DB_URL` | secret | GitHub secret, in both repositories | migrations (nexus-ai), backups (nexus-ai-backups) |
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

## 4. Who can sign up

Sign-up has been open to everyone since 2026-12-25, the owner's decision (SECURITY §2). Anyone
signs in with GitHub (or Google: §7), then confirms they are 18 or older, accepts the Terms and
passes Turnstile before they can chat. To stop one account, ban it in Authentication → Users.

**Making it invite-only again:** Authentication → Auth Hooks → Before User Created → on, with
`public.before_user_created_hook`. Accounts that exist stay. Then change what says sign-up is
open: `"enabled": true` in `supabase/config.jsonc`, the bot's facts (`ABOUT_NEXUS`), the
sign-in page's and the callback page's wording, `e2e/sign-up.spec.ts` and the README. The
invite list still holds the 15 addresses invited before sign-up opened. To invite someone, in
the Supabase dashboard → SQL Editor:

```sql
select public.invite_signup('their.address@example.com');
```

They can then sign in with GitHub or Google, using that address. To see the list:
`select email, created_at from private.signup_invites order by created_at;` To withdraw an invite
that hasn't been used: `delete from private.signup_invites where email = '…';` (an account that
exists stays; ban it in Authentication → Users).

## 5. Restoring a backup

The nightly job, in the private repository `himanthroyal-ai/nexus-ai-backups`, keeps 14 days of
encrypted dumps (Actions → "Nightly database backup" → a run → Artifacts → `database-backup`).
With the backup key saved as `backup-key.txt`:

```sh
gh run download <run-id> --repo himanthroyal-ai/nexus-ai-backups --name database-backup --dir restore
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
- Providers: GitHub on, Google on (since 2026-12-26, §7); Email, Phone and anonymous sign-ins
  off.
  The sign-in page shows only the providers switched on here.
- Hooks: Customize Access Token → `public.custom_access_token_hook`; Before User Created: off since
  2026-12-25, as sign-up is open (§4). Without the first, the API refuses every sign-in with 503
  (`auth_hook_missing`), on purpose.
- Refresh token rotation on (reuse interval 10 s); two-factor with an authenticator app on, by phone
  off.
- Legacy API keys (`anon`, `service_role`) disabled: only `sb_publishable_…` and `sb_secret_…` work.
- The legacy HS256 JWT secret revoked (2026-12-16): Supabase trusts only the ES256 signing key, so a token signed with the old secret is refused (`PGRST301`). A new project should revoke it as soon as no token signed with it is in use. The Management API's `/postgrest` answer carries that secret: read only the fields you need from it.

## 7. Google sign-in

On since 2026-12-26 (left out at launch). Free, with no card: if Google asks for a card or UPI,
that is its paid "free trial" sign-up; open https://console.cloud.google.com/projectcreate
directly instead. The steps as they worked:

1. https://console.cloud.google.com/projectcreate → project `NEXUS AI` → select it.
2. https://console.cloud.google.com/auth/overview → **Get started**: support and contact email the
   owner's, audience **External**. Google refused `NEXUS AI` as the app's name ("does not comply
   with Google's requirements"), so the app has another name, the one its consent screen shows.
3. **Branding**: home page `https://nexus-ai.nexus-ai-assistant.workers.dev`, privacy policy
   `…/privacy`, terms of service `…/terms`, authorised domains `nexus-ai-assistant.workers.dev`
   and `czhhehcdnnzwtqgardas.supabase.co`, no logo (a logo needs Google's review). **Publish
   app** stays greyed out until this is saved.
4. **Audience → Publish app → Confirm**: "In production". Only name, email and picture are asked
   for, so Google needs no review. In Brave it failed ("An error updating your app has
   occurred") until Shields were switched off for the page.
5. Open Supabase → Authentication → Sign In / Providers → Google first: Google shows the
   client's secret only once.
6. **Clients → Create client**: Web application, one authorised redirect URI:
   `https://czhhehcdnnzwtqgardas.supabase.co/auth/v1/callback`.
7. In Supabase's Google panel: on, the Client ID and secret pasted there (never anywhere else),
   every other switch left as it is, **Save**.
8. Check: `auth/v1/settings` lists `google: true`, the sign-in page shows "Continue with Google",
   and a Google account signs in. Google's page says "to continue to
   czhhehcdnnzwtqgardas.supabase.co": showing the site's own name there would need a custom
   domain, a paid Supabase add-on.

## 8. Routine checks

| When | Check | Where |
|---|---|---|
| Each day you use it | The nightly backup and the last deploy are green | GitHub → Actions |
| Each week | Errors in the logs (§10); each model's state and allowance left | Cloudflare Observability; `/admin` |
| Each week | Dependabot's pull requests: merge only what passed CI and the 7-day rule | GitHub → Pull requests |
| Each month | The allowances that last a month (§9): Supabase egress and storage, GitHub Actions minutes | Supabase → Usage; GitHub → Settings → Billing |
| Each month | The keys' expiry dates (§12), and the cost checklist | this file; FREE_TIER_MATRIX §7 |
| Every three months | A test restore into a scratch project (§5), then delete the project | Supabase |
| Before each deploy | The cost checklist | FREE_TIER_MATRIX §7 |

`/admin` is for administrators only. To become one, run in the Supabase SQL Editor
`update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role": "admin"}' where email = '…';`
then sign out of NEXUS and in again.

## 9. Watching the free allowances

What runs out first, and where to see it (FREE_TIER_MATRIX §1 has every allowance):

| Allowance | Resets | Where to look | What the app does when it runs out |
|---|---|---|---|
| Groq: gpt-oss-120b's and gpt-oss-20b's 100 requests a day each, 8,000 tokens a minute | daily | `/admin` (allowance left per model); console.groq.com → Settings → Limits | Answers move to Workers AI; titles, summaries and memory to its gpt-oss-20b |
| Workers AI: 10,000 neurons a day, shared by chat, embeddings, reranking and pictures | 00:00 UTC | `/admin`; Cloudflare → AI → Workers AI | Answers stay on Groq; indexing pauses and offers to go on later; memory lookup and reranking are skipped; pictures wait (Gemma 4 is the only model that can see) |
| Durable Objects: 100,000 requests and 13,000 GB-s a day | 00:00 UTC | Cloudflare → Workers & Pages → `nexus-ai` → Metrics | Turns fail until the reset |
| Workers: 100,000 requests a day | 00:00 UTC | the same Metrics page | Cloudflare answers with error 1027 |
| Supabase database: 500 MB | — | `/admin` ("Nearly full" from 80%); Supabase → Usage | Supabase restricts the project to read-only |
| Supabase egress 5 GB and storage 1 GB | monthly | Supabase → Usage | Supabase warns, then restricts |
| GitHub Actions on a private repository: 2,000 minutes. nexus-ai is public, so its CI and deploys are free; only the backups (about 4 minutes a night) count | monthly | GitHub → Settings → Billing | **No backups** until the month ends |
| Messages per person: the daily cap (the sidebar's "Messages today") | daily | the sidebar | That person is told when they can write again |

When every model's allowance is used up, people are told when to try again. Nothing is billed:
no account has a card.

## 10. Reading the logs

Cloudflare → Workers & Pages → `nexus-ai` → Observability. Only NEXUS's own lines are kept (never
messages, queries, addresses or keys: SECURITY §12), and only for a few days on the free plan
(see Cloudflare's Observability pricing page), so look within days. Each line has `level`, `message` (the event's name, as below)
and, for a request, `traceId`. An error a person reports shows its trace id: search for it to see
that turn.

Look into these when they appear (level `error`):

| Event | What it means |
|---|---|
| `unhandled_error`, `turn_crashed`, `agent_crashed` | A bug: a request or a turn ended unexpectedly. A crashed turn tells the person and closes its answer as failed |
| `crashed_turn_not_closed` | A crashed turn's answer couldn't be closed: it shows as interrupted until the next message |
| `turn_not_started`, `turn_not_saved`, `agent_not_saved`, `agent_not_resumed` | The database didn't answer: check Supabase's status and allowances |
| `answer_failed` | No model could answer (a warning when a provider was the cause) |
| `usage_rollup_failed`, `memory_purge_failed`, `document_cleanup_failed`, `image_cleanup_failed`, `agent_cleanup_failed` | The hourly job's step failed; it runs again next hour |
| `turnstile_unavailable` | Cloudflare's human check didn't answer; sign-ups wait |
| `web_search_unclaimed` | A web search's allowance couldn't be checked, so the search wasn't made |

Warnings worth a look when frequent: `model_fallback` (a provider failing), `flagged_passage_used`
(a document or page tried to instruct the AI), `turnstile_rejected`, `title_failed`,
`summary_failed`, `memory_failed`, `query_embedding_failed`, `rerank_skipped`, `usage_not_recorded`
(what a title or summary cost wasn't counted), `model_probe_unreleased` (a model that recovered
waits up to a minute longer for its test call).

A request refused with 503 `auth_hook_missing` means the Customize Access Token hook is off (§6).

## 11. When a provider or an allowance runs out

- **Groq answers 429 or is down:** nothing to do. The router moves to Workers AI and tries Groq
  again later (its circuit breaker, ARCHITECTURE §7). If it lasts, `/admin` shows it failing.
- **Groq answers 401** (people see "The AI model is not set up correctly"): the key was revoked or
  deleted. Make a new one (§12).
- **Workers AI's neurons are used up:** wait for 00:00 UTC. Chat goes on through Groq; documents
  finish indexing after the reset when their owner presses "go on".
- **A model misbehaves** (wrong answers, errors): `/admin` → switch it off. It applies to everyone at
  their next message, and one model always stays on.
- **Supabase is down or read-only:** turns fail with a message and a trace id; nothing is lost
  that was saved. Check status.supabase.com and the database size. To free space, delete what
  owners agree to lose; never upgrade the plan.
- **GitHub Actions minutes run out:** backups stop until the month ends (only
  `himanthroyal-ai/nexus-ai-backups` uses minutes). Take one by hand if needed (the steps in its
  `.github/workflows/backup.yml`, run from this computer).
- **Cloudflare refuses requests (1027) or Durable Objects run out:** wait for 00:00 UTC. If it
  repeats, lower the per-person daily cap of 40 messages (a new migration that replaces
  `private.daily_message_cap()`, first set in `20261211130000_chat_engine.sql`). The cap already falls below half when the
  models' allowance runs low. A new cap also changes the bot's facts about itself
  (`ABOUT_NEXUS` in `packages/core/src/conversation/prompts.ts`), and so does any change to a
  page, a setting's name or a limit they mention.

## 12. Keys and tokens: expiry and rotation

Make the new key first, put it in place, check the site (`pnpm e2e:smoke`, or one chat), then
delete the old one. Never paste a key into a file in the repository or into a chat.

| Key | Expires | Where it is made | Where it goes |
|---|---|---|---|
| `GROQ_API_KEY` | never (until deleted) | console.groq.com → API Keys | Worker secret (§2), and the Windows user variable for development |
| `SUPABASE_SECRET_KEY` | never | Supabase → Project Settings → API Keys → Secret keys → new key | Worker secret |
| `TURNSTILE_SECRET_KEY` | never | Cloudflare → Turnstile → the widget → Rotate secret key | Worker secret |
| `CLOUDFLARE_API_TOKEN` (deploys) | about 2027-12-16 (made 2026-12-16, a year) | dash.cloudflare.com/profile/api-tokens → the deploy token → Roll | GitHub secret |
| `SUPABASE_DB_URL` (its password) | never | Supabase → Project Settings → Database → Reset database password | GitHub secret, the whole connection string again, in both nexus-ai and nexus-ai-backups |
| GitHub sign-in client secret | never | github.com/settings/developers → OAuth Apps → NEXUS AI → Generate a new client secret | Supabase → Authentication → Providers → GitHub |
| Google sign-in client secret | never | console.cloud.google.com/auth/clients → the web client → Add secret; once Supabase has the new one, disable and delete the old | Supabase → Authentication → Providers → Google |
| Supabase's JWT signing key (ES256) | never | Supabase → Project Settings → JWT Keys → create a standby key, then rotate | nowhere: the API reads Supabase's public keys |
| The backup key (age) | never | `age-keygen` on your computer | the public half in nexus-ai-backups' GitHub variable `BACKUP_AGE_RECIPIENT`; the private half with you. Keep the old private key until the last backup made with it is gone (14 days) |
| Your Supabase access token (development only) | 2027-01-20 (renewed 2026-12-21: `nexus-dev`, the NEXUS AI project only, Full access) | supabase.com/dashboard/account/tokens | a Windows user variable; the site doesn't use it |
| Your Cloudflare token (development only) | 2027-03-11 | dash.cloudflare.com/profile/api-tokens | a Windows user variable; the site doesn't use it |

Replacing `SUPABASE_DB_URL` or the deploy token takes effect at the next CI run: re-run the last
one to check. A Worker secret takes effect at once, without a deploy.
