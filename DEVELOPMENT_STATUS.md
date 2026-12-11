# NEXUS AI — Development Status

_Last updated: 2026-12-11_

## Current phase

**Phase 2 — Database & authentication: complete.** Every exit criterion is met:
- green locally and in CI on GitHub (pull request #4);
- a real GitHub sign-in worked from start to finish.

**Phase 3** (chat engine) starts only after your approval.

## Phases

| Phase | Status |
|---|---|
| 0 Research & planning | ✅ Complete |
| 1 Project foundation | ✅ Complete (2026-12-11) |
| 2 Database & authentication | ✅ Complete (2026-12-11) |
| 3 Chat engine | ⏳ |
| 4 Model provider system | ⏳ |
| 5 Memory engine | ⏳ |
| 6 Document intelligence & RAG | ⏳ |
| 7 Agentic system | ⏳ |
| 8 Web research & multimodal | ⏳ |
| 9 Advanced frontend | ⏳ |
| 10 Testing & security | ⏳ |
| 11 Free deployment | ⏳ |
| 12 Optimization | ⏳ |

## Phase 2 exit criteria

| Criterion | Status |
|---|---|
| Migrations apply to a fresh database | ✅ `pnpm db:reset` rebuilt the local database from all 9 migrations and the seed without errors. CI starts from an empty database on every run. |
| The RLS suite passes for all tables (two-user tests) | ✅ 114 pgTAP tests pass. All 21 tables have Row Level Security switched on, and every one of them is covered by the tests. |
| Auth end-to-end tests pass | ✅ 12 sign-in tests and 10 account API tests pass on desktop and mobile, whether or not a sign-in provider is switched on. They simulate GitHub's side.<br>**A real GitHub sign-in also worked** on 2026-12-11, with your OAuth app "NEXUS AI (local)": GitHub, back to the app, the set-up page, then the app, with no failed request on the server. The account was saved as onboarded, with the terms version and your choices. |
| The API rejects missing, expired and forged tokens | ✅ Tested in Cloudflare's runtime: no token, a malformed header, an expired token, an unsigned one (`alg: none`), HS256 algorithm confusion, an untrusted key, an unknown key id, another issuer or audience, the `anon` and `service_role` roles, anonymous users and a subject that isn't a user id. If the signing keys can't be fetched, the API answers 503 and lets no request through. |

## Completed modules

### Phase 2 (2026-12-11)

- **Database (`supabase/`):**
  - 9 forward-only migrations create the 21 tables of [DATABASE_DESIGN](docs/DATABASE_DESIGN.md), with constraints, indexes and triggers. Every table has Row Level Security, and users may write only the columns granted to them. The storage buckets have their own policies.
  - Database functions: `complete_onboarding`, plus first versions of `begin_turn` and `finalize_turn` for the chat engine.
  - Only the server writes answers, citations and system messages, so nobody can plant a fake answer in their own history ([DATABASE_DESIGN §9](docs/DATABASE_DESIGN.md)).
  - The local stack signs its tokens with ES256, like hosted projects.
  - The seed adds providers, models and tool definitions; no user data.
- **Worker (`apps/api`):**
  - Every account route checks the sign-in token: ES256 only, verified against the project's published keys (cached, and refreshed when the keys rotate).
  - Database calls run with the user's own token, so Row Level Security applies. The secret key is read in one file only (ESLint enforces this) and used only where the server must act for itself.
  - Turnstile verification for onboarding, bound to its action and hostname. Test keys are refused in production.
  - Endpoints: `GET /api/v1/me`, `POST /api/v1/me/onboarding` and `PATCH /api/v1/me/preferences`. Conversations: list (paged, in sidebar order, with an archived filter), create, get one, rename/pin/archive, and delete.
- **Shared contracts (`packages/shared`):** account and conversation schemas used by both the UI and the API.
- **Web (`apps/web`):**
  - A sign-in page that offers only the providers that are switched on: GitHub and Google, with PKCE.
  - A callback page that exchanges the code once and explains failures in its own words, never in the provider's. Afterwards it returns to the page the visitor wanted, after checking that the page is on this site.
  - Onboarding: display name; which free AI providers may answer (by default only those that don't train on chats); 18+ and terms confirmation; a Turnstile check.
  - Signed-out visitors are sent to sign in, and new accounts to onboarding.
  - An account menu with sign-out, which also ends the session on the server.
  - An expired session is renewed once, quietly. If that fails, the user is signed out with a clear message.
  - GitHub's and Google's own tokens, which Supabase passes on once after sign-in, are never stored in the browser. NEXUS doesn't call those services for the user.
  - Terms of Use and Privacy Notice, marked as drafts for the development preview.
  - The page security policy (CSP) now also allows Turnstile, the sign-in service and the GitHub and Google avatar hosts, and nothing else.
  - The build stops if a secret could reach the browser: a public variable with a secret-looking name, a Supabase secret key, a private key, or the value of any secret-named variable.
- **CI:** the end-to-end job is now "Database and end-to-end". It starts a minimal local Supabase, runs the pgTAP tests, the schema lint and the security and performance advisors, checks that the generated database types are current, and then runs the end-to-end tests.
- **Docs:** README (Docker setup, local sign-in), SECURITY, TECH_STACK, DATABASE_DESIGN, FREE_TIER_MATRIX and the roadmap's accounts table now match what was built.

### Phase 1 (2026-12-11)

- **Monorepo and tooling:** pnpm 12.29.0 workspaces, strict TypeScript 6.0.3 with one shared base config, ESLint 10 (type-checked strict rules, Next.js and React Hooks rules), Prettier. Internal packages are compiled by the apps that use them.
- **`packages/shared`:** Zod contracts for the API (health response, error envelope) and the streaming (SSE) event types, encoder and parser. Web and API both import them, so they can't drift apart.
- **`packages/core`:** typed application errors, the error envelope, W3C trace-context parsing.
- **`apps/api`** (Cloudflare Worker):
  - Hono with a generated OpenAPI 3.1 document (`/api/v1/openapi.json`) and `GET /api/v1/health`.
  - A trace id on every response, continuing an incoming `traceparent`.
  - Structured JSON logs that leave out query strings and bodies.
  - One error envelope everywhere, with internal details hidden on 500s.
  - Security headers; CORS only in local development and only for `http://localhost:3100`.
  - The same Worker serves the static UI and its real 404 page.
- **`apps/web`** (Next.js 16.5 static export):
  - App shell with a collapsible sidebar (Ctrl/⌘+B), mobile drawer, top bar and skip link.
  - Dark and light themes with no flash on load; NEXUS design tokens.
  - A live API status pill and status panel; a 404 page.
  - Every page gets a Content-Security-Policy that allows only its own inline scripts, by hash. Browser security headers come from `public/_headers`.
- **Tests:**
  - Vitest unit tests, in Node plus happy-dom for hooks and DOM code.
  - API tests inside Cloudflare's real runtime (`@cloudflare/vitest-plugin`).
  - Playwright end-to-end tests on desktop Chrome and a Pixel 7 profile, with axe accessibility checks and a guard that fails any test that logs an unexpected console error.
- **CI:** GitHub Actions with three jobs:
  - checks: frozen install, generated types up to date, type-check, lint, format, tests with coverage, build;
  - end-to-end tests;
  - gitleaks secret scan, using a checksum-verified binary.

  Every action is pinned to a commit. Dependabot proposes updates weekly, holding back releases newer than 7 days.
- **Runtime spike** ([spikes/runtime](spikes/runtime/README.md)): two throwaway Workers and scripts that measure CPU on the real Free plan through `wrangler tail`. It ran on 2026-12-11 (results below), and both Workers were then deleted.

## Test results (2026-12-11, local, Windows)

| Suite | Result | Coverage (statements) |
|---|---|---|
| `packages/shared` | 13 passed | 97.6% |
| `packages/core` | 20 passed | 93.2% |
| `apps/web` unit | 92 passed | 91.8% |
| `apps/api` (in Cloudflare's runtime) | 75 passed | 86.2%. The routes for a single conversation and for preferences are tested end to end against the real database instead (`e2e/account-api.spec.ts`). |
| Database (pgTAP) | 114 passed, on a freshly rebuilt database | — |
| Database lint and advisors | No issues. The security and performance checks ran; health checks need a hosted project. | — |
| End-to-end (Playwright: desktop, mobile) | 79 passed, 3 skipped by design (desktop-only or mobile-only checks), 0 failed | — |
| Real GitHub sign-in (by hand, in your browser) | Worked on the first try; every server request succeeded | — |
| Accessibility (axe, WCAG 2.2 AA rules) | 0 serious or critical issues: overview, sign-in and onboarding in dark and light; Terms; Privacy; the 404 page | — |
| Secret scan (gitleaks 8.30.1) | No leaks in the 191 files that would be committed. The first scan flagged a test fixture shaped like a private key; the test now builds it at run time. | — |
| Build | Static export ✅: 8 pages, each with its own CSP; the leak guard checked 52 output files. Worker bundle 581.77 KiB (136.79 KiB gzipped) against a 64 MiB limit. | — |
| **CI on GitHub** (pull request #4, Ubuntu 24.04) | All three jobs passed in 3 min 37 s:<br>• 200 unit tests;<br>• database: 114 pgTAP tests, no lint or advisor warnings, and the generated types match;<br>• end-to-end: 79 passed, 3 skipped by design;<br>• gitleaks over the full history: no leaks.<br>The bundle size is identical to the Windows build. | Same as local |

Run them yourself with `pnpm check`, `pnpm e2e` and the `pnpm db:*` commands. See [README.md](README.md).

## Runtime spike results (2026-12-11)

Two throwaway Workers ran on your free Cloudflare account, served from the Singapore data centre, and were deleted the same day. Afterwards, Cloudflare's API showed no Workers and no Durable Object namespaces left on the account. The full numbers are in [FREE_TIER_MATRIX §6](docs/FREE_TIER_MATRIX.md).

| Question | Answer |
|---|---|
| Can a Free Worker stream a whole answer? | **No.**<br>• 1K tokens cost **39 ms** of CPU, or **10–13 ms** with batched writes, against a 10 ms limit.<br>• In one of three passes, Cloudflare cut most streams off mid-answer while still returning HTTP 200. |
| Can a Durable Object do it? | **Yes.**<br>• It used **26 ms** for 1K tokens, and **32–41 ms** for 4K tokens with batched writes.<br>• Every answer arrived complete.<br>• One request ran **9.3 s** of CPU and completed.<br>• The Worker relaying the stream used **0–1 ms**. |
| Rate Limiting binding on Free | Works. |
| JWT verification (ES256) | ≈ 1 ms of CPU. |
| Embedding batches (EmbeddingGemma 2) | Calls of up to 64 passages work: 5–6 ms of Worker CPU, 2.1–2.5 s. |

**Decision (ADR-015):** each chat turn runs in a `TurnRunner` Durable Object, one per conversation. The Worker authenticates, rate-limits and relays. Phase 3 builds it.

## Deviations from the plan

Phase 1:
1. **The composer arrives with the chat engine (Phase 3).** A composer that can't send yet would be a dead control, which the roadmap rules out.
2. **The 768–1279 px sidebar "rail" moves to Phase 9.** For now the sidebar collapses at any width from 768 px and becomes a drawer below that.
3. **`packages/eval` moves to Phase 5 and `supabase/` to Phase 2,** where they get their first content.
4. **The theme uses a one-line inline script instead of `next-themes`.** One dependency fewer, and the script's hash fits the CSP.
5. **The web dev server runs on port 3100.** Port 3000 is taken by an existing Docker container on this machine.
6. **`@cloudflare/vitest-plugin` replaces `@cloudflare/vitest-pool-workers`,** which Cloudflare renamed and deprecated.
7. **Chat turns run in a Durable Object, not in the Worker (ADR-015).** The spike showed that a Free Worker can't stream a whole answer within its CPU limit.

Phase 2:
8. **The Worker checks Turnstile itself, on the onboarding step.** Supabase's CAPTCHA setting doesn't cover OAuth sign-ins, so it couldn't protect ours.
9. **Smaller Supabase clients.** The Worker uses `@supabase/postgrest-js` and the browser uses `@supabase/auth-js`, instead of all of `supabase-js`.
10. **No email/password sign-in yet.** The roadmap made it depend on a free SMTP provider, and none has been checked; that moves to Phase 11. The local configuration already requires 15-character passwords for when it arrives.
11. **The hosted Supabase project is created in Phase 11, when we deploy.** Everything in Phase 2 runs on the local stack, and a Free project that sits idle for 7 days is paused.

## Known issues

1. **Next.js 16.5.1 bug, Windows builds only:**
   - Route prefetch files are written into nested folders, so every prefetch would 404.
   - `apps/web/scripts/postbuild.ts` moves them to the right names.
   - Linux builds (CI and deploys) are unaffected, and there the step finds nothing to move. The first CI run confirmed this.
   - Remove the step once Next.js fixes the bug.
2. **The API bundle includes Zod's 64 translation files** (about 364 KiB before minifying), which are never used. They count toward no limit that matters; trimming them is a Phase 12 task.
3. **pnpm reports `node-domexception` as deprecated.** It comes from Wrangler's own Cloudflare SDK (development tooling only), and there is nothing to fix on our side.
4. **`wrangler dev` sometimes prints an assertion error when it stops on Windows.** It appears after the server has already shut down, and it is harmless.
5. **Cloudflare enforces the Worker's 10 ms CPU limit only some of the time,** and a stream cut off by it still returns HTTP 200.
   - The design keeps heavy work out of the Worker (ADR-015).
   - The chat client will show a stream that ends without `done` as interrupted, with Retry (Phase 3).
6. **Your workers.dev subdomain is `nexus-spike-runtime`.**
   - Wrangler registered it automatically during the spike.
   - Every Worker URL on the account uses it, including the future app address.
   - Renaming it is free and optional, any time before Phase 11.
7. **Google sign-in hasn't been tried with a real account.** It runs through the same code as GitHub. Its OAuth client is created in Phase 11, together with the production one for GitHub.
8. **The Terms of Use and Privacy Notice are drafts.** They need your review, ideally by someone qualified, before the public launch in Phase 11.
9. **Supabase CLI 3.6.0 is out.** We stay on 3.5.0 until an update passes the 7-day rule; Dependabot proposes it.
10. **`pnpm db:start` prints the local stack's keys.** They work only on this machine, against the local stack, so this is harmless. CI hides that output anyway.

## Notes for later phases

- **Phase 3:** when `finalize_turn` reports `assistant_message_not_open`, the Durable Object must treat the answer as already closed (for example, because the user stopped it), not as an error.
- **Phase 10:** consider recording consent changes in the audit log.
- **Phase 11:**
  - Build what we deploy in clean CI, so a local `.env.local` (which points at 127.0.0.1) can never end up in production. Add a build check that refuses a local Supabase address in a production build.
  - Create the Supabase project in Singapore, switch on GitHub and Google with production callback URLs, and check its pgvector version.
  - Use real Turnstile keys: the site key in the web build, the secret as a Worker secret.
  - Add email/password sign-in only if a free SMTP provider checks out.
  - Review the Terms and Privacy drafts.

## Open questions

Answered by the Phase 1 spike (FREE_TIER_MATRIX §6):
- **Durable Object CPU limit on Free:** large; a 9.3 s request completed.
- **CPU per streamed turn in a Free Worker:** over the limit (see above).
- **Rate Limiting binding on Free:** works.

Still open:
- **Gemini per-project limits:** shown in AI Studio once a key exists.
- **A free SMTP provider for email/password sign-in:** moved to Phase 11.
- **pgvector on the hosted project:** checked when the project is created. The local stack has 0.8.2, which has the iterative scans we need.

## Development environment (checked 2026-12-11)

| Tool | Status |
|---|---|
| Node.js | v24.19.0 ✅ |
| pnpm | 12.29.0 ✅ (installed globally with npm; the repo pins this version) |
| Wrangler | 4.173.1, a project dev-dependency (no global install) |
| Playwright | 1.66.0 with Chromium; its browser cache is about 1 GB in `%LOCALAPPDATA%\ms-playwright` |
| Git / GitHub CLI | 2.55.0 / 2.97.0 ✅. Signed in as `himanthroyal-ai`; `main` tracks the private repo [himanthroyal-ai/nexus-ai](https://github.com/himanthroyal-ai/nexus-ai). Commits use your GitHub no-reply address. |
| Cloudflare | Free account ✅. Wrangler reads the `CLOUDFLARE_API_TOKEN` Windows user variable; the token is never written to a file. Nothing is deployed. |
| Docker | 29.7.2, daemon running ✅. Runs the local Supabase stack. |
| Supabase | CLI 3.5.0, a project dev-dependency. The local stack uses ports 54321 (API) and 54322 (database). Your Supabase account is ready; no project has been created yet (Phase 11). |
| Ollama | Installed, not running (start it when needed) |
| Hardware | i7-14650HX, 23.7 GB RAM, RTX 5050 Laptop 8 GB VRAM; E: 156 GB free (`node_modules` takes 1.1 GB) |

## Deployment status

Not deployed:
- The spike's two Workers ran on your Cloudflare account on 2026-12-11 and were deleted the same day.
- The code is on GitHub in the **private** repo [himanthroyal-ai/nexus-ai](https://github.com/himanthroyal-ai/nexus-ai). Phase 2 arrives through pull request #4. The repo stays private until the project is complete. Making it public later needs your go-ahead and a full secret scan of its history first.

## Account security (2026-12-11)

- **Cloudflare API token:** replaced after it was visible on screen during setup. The new value is in the `CLOUDFLARE_API_TOKEN` user variable and works.
- **Cloudflare Global API Key:** changed. You confirmed this; I can't check it without using the key. Nothing in the project uses it.
- **GitHub CLI:** signed in through the browser. The token is in the Windows credential store, not in any file.
- **GitHub OAuth app "NEXUS AI (local)":** for signing in on this computer only. Its client ID and secret are in Windows user variables, never in a file or the chat. If the secret is ever exposed, generate a new one on GitHub and replace the variable.
- **Optional:** rename the workers.dev subdomain (see known issue 6).

## Next recommended task

1. **Phase 3** (chat engine), with your approval.
2. **Dependabot's update requests:** merge the Tailwind patch (#1) once it has caught up with Phase 2. Decline the major updates of the Node.js types (#2: we run Node 24) and of TypeScript (#3: version 7 fails CI, and the tooling doesn't support it yet), and tell Dependabot to skip those major versions.
