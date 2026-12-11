# NEXUS AI — Development Status

_Last updated: 2026-12-11_

## Current phase

**Phase 1 — Project foundation: complete.** Every exit criterion is met:
- green locally and in CI on GitHub;
- the Cloudflare runtime spike is done.

**Phase 2** (database and authentication) starts only after your approval.

## Phases

| Phase | Status |
|---|---|
| 0 Research & planning | ✅ Complete |
| 1 Project foundation | ✅ Complete (2026-12-11) |
| 2 Database & authentication | ⏳ |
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

## Phase 1 exit criteria

| Criterion | Status |
|---|---|
| All checks green locally | ✅ Type-check, lint, format, 95 unit tests, build |
| All checks green in CI | ✅ First run on GitHub (2026-12-11): all three jobs passed. See [.github/workflows/ci.yml](.github/workflows/ci.yml) and the CI row under Test results. |
| `/api/health` returns 200 under `wrangler dev` | ✅ Checked by hand and by the E2E suite |
| The shell renders in both themes | ✅ E2E and accessibility checks in dark and light |
| Playwright smoke test passes | ✅ 23 passed, 3 skipped by design, 0 failed |
| Spike report with real numbers | ✅ Run on your free Cloudflare account on 2026-12-11. Results are in [FREE_TIER_MATRIX §6](docs/FREE_TIER_MATRIX.md); they decided ADR-015. |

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

## Completed modules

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
- **Runtime spike** ([spikes/runtime](spikes/runtime/README.md)): two throwaway Workers and scripts that measure CPU on the real Free plan through `wrangler tail`. It ran on 2026-12-11 (results above), and both Workers were then deleted.

## Test results (2026-12-11, local, Windows)

| Suite | Result | Coverage (statements) |
|---|---|---|
| `packages/shared` | 13 passed | 100% |
| `packages/core` | 20 passed | 93.2% |
| `apps/web` unit | 44 passed | 96.7% (only the build step's command-line wrapper is uncovered; every build runs it) |
| `apps/api` (in Cloudflare's runtime) | 18 passed | 97.3% |
| End-to-end (Playwright: desktop, mobile) | 23 passed, 3 skipped by design (desktop-only or mobile-only checks), 0 failed | — |
| Accessibility (axe, WCAG 2.2 AA rules) | 0 serious or critical issues: overview in dark and light, 404 page | — |
| Secret scan (gitleaks 8.30.1) | No leaks in the 122 files that would be committed | — |
| Build | Static export ✅. Worker bundle 527.9 KiB (119.3 KiB gzipped) against a 64 MiB limit; startup about 32 ms locally against a 1 s limit | — |
| **CI on GitHub** (Ubuntu 24.04, first run) | All three jobs passed in 80 s:<br>• 95 unit tests;<br>• end-to-end: 23 passed, 3 skipped by design;<br>• gitleaks over the full history: no leaks.<br>The bundle size and page CSP hashes are identical to the Windows build. | Same as local |

Run them yourself with `pnpm check` (everything except end-to-end) and `pnpm e2e`. See [README.md](README.md).

## Deviations from the plan

1. **The composer arrives with the chat engine (Phase 3).** A composer that can't send yet would be a dead control, which the roadmap rules out.
2. **The 768–1279 px sidebar "rail" moves to Phase 9.** For now the sidebar collapses at any width from 768 px and becomes a drawer below that.
3. **`packages/eval` moves to Phase 5 and `supabase/` to Phase 2,** where they get their first content.
4. **The theme uses a one-line inline script instead of `next-themes`.** One dependency fewer, and the script's hash fits the CSP.
5. **The web dev server runs on port 3100.** Port 3000 is taken by an existing Docker container on this machine.
6. **`@cloudflare/vitest-plugin` replaces `@cloudflare/vitest-pool-workers`,** which Cloudflare renamed and deprecated.
7. **Chat turns run in a Durable Object, not in the Worker (ADR-015).** The spike showed that a Free Worker can't stream a whole answer within its CPU limit.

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

## Open questions

Answered by the Phase 1 spike (FREE_TIER_MATRIX §6):
- **Durable Object CPU limit on Free:** large; a 9.3 s request completed.
- **CPU per streamed turn in a Free Worker:** over the limit (see above).
- **Rate Limiting binding on Free:** works.

Still open:
- **Gemini per-project limits:** shown in AI Studio once a key exists.
- **A free SMTP provider for email/password sign-in:** Phase 2.

## Development environment (checked 2026-12-11)

| Tool | Status |
|---|---|
| Node.js | v24.19.0 ✅ |
| pnpm | 12.29.0 ✅ (installed globally with npm; the repo pins this version) |
| Wrangler | 4.173.1, a project dev-dependency (no global install) |
| Playwright | 1.66.0 with Chromium; its browser cache is about 1 GB in `%LOCALAPPDATA%\ms-playwright` |
| Git / GitHub CLI | 2.55.0 / 2.97.0 ✅. Signed in as `himanthroyal-ai`; `main` tracks the private repo [himanthroyal-ai/nexus-ai](https://github.com/himanthroyal-ai/nexus-ai). Commits use your GitHub no-reply address. |
| Cloudflare | Free account ✅. Wrangler reads the `CLOUDFLARE_API_TOKEN` Windows user variable; the token is never written to a file. Nothing is deployed. |
| Docker | 29.7.2, daemon running ✅ (local Supabase from Phase 2) |
| Supabase CLI | Added as a dev-dependency in Phase 2 |
| Ollama | Installed, not running (start it when needed) |
| Hardware | i7-14650HX, 23.7 GB RAM, RTX 5050 Laptop 8 GB VRAM; E: 156 GB free (`node_modules` takes 1.1 GB) |

## Deployment status

Not deployed:
- The spike's two Workers ran on your Cloudflare account on 2026-12-11 and were deleted the same day.
- The code is on GitHub in the **private** repo [himanthroyal-ai/nexus-ai](https://github.com/himanthroyal-ai/nexus-ai). It stays private until the project is complete. Making it public later needs your go-ahead and a full secret scan of its history first.

## Account security (2026-12-11)

- **Cloudflare API token:** replaced after it was visible on screen during setup. The new value is in the `CLOUDFLARE_API_TOKEN` user variable and works.
- **Cloudflare Global API Key:** changed. You confirmed this; I can't check it without using the key. Nothing in the project uses it.
- **GitHub CLI:** signed in through the browser. The token is in the Windows credential store, not in any file.
- **Optional:** rename the workers.dev subdomain (see known issue 6).

## Next recommended task

**Phase 2, with your approval:** database and authentication. It needs a free Supabase account and GitHub and Google sign-in apps; I'll give click-by-click steps when we get there.
