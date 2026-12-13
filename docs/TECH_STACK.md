# NEXUS AI — Technology Stack

> Status: **Phase 0 — awaiting approval.** Exact package versions are resolved at install time in Phase 1 and pinned in the lockfile. Limits cited here are from [FREE_TIER_MATRIX](FREE_TIER_MATRIX.md) (verified 2026-12-11).

## 1. Stack at a glance

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript (strict)** everywhere | One language for browser, API, engines and evals; shared types end to end. |
| Monorepo | **pnpm workspaces** (pnpm 12, pinned in `packageManager`); internal packages ship TypeScript source that each consumer compiles | Strict dependency isolation and fast installs. No project references or Turborepo until build times justify them. |
| Frontend framework | **Next.js (App Router) as a static export** + React | Your chosen framework. The static export runs with zero server CPU and is served free and unlimited (§3). |
| Styling / components | **Tailwind CSS v4** + **shadcn/ui** (Radix primitives) + lucide icons | Accessible primitives we own and restyle to the NEXUS design language. |
| Client state | **TanStack Query** (server state) + **Zustand** (streaming and UI state) | Cache and invalidation for API data; tiny global store for live streams. |
| Markdown / code | react-markdown + remark-gfm + **rehype-sanitize**; **Shiki** (lazy-loaded, limited languages) | Safe rendering (no raw HTML, no remote images); high-quality highlighting without bloating first load. |
| Forms | react-hook-form + Zod resolvers | Same Zod schemas as the API. |
| API runtime | **Cloudflare Workers (Free)** | Your chosen runtime: free 100k requests/day, no cold-start sleep, Workers AI binding. Its 10 ms CPU limit shapes the design (§4). |
| API framework | **Hono** + **@hono/zod-openapi** + **Zod** | Built for Workers and tiny. OpenAPI 3.1 is generated from the same schemas that validate requests. |
| Auth verification | **jose** (JWKS, ES256) | Standard, Workers-compatible; JWKS cached at module scope. |
| Coordination state | **Durable Objects (SQLite-backed)** | Atomic, strongly consistent quota/breaker/rate-limit state with no external subrequests and no billing path. Replaces Upstash. |
| Database | **Supabase Postgres** + **pgvector** (`halfvec`) + **pg_trgm** | Relational data, vectors and full-text search in one place, with RLS. |
| Data access | **`@supabase/postgrest-js`** with **RPCs for hot paths** | Runs as the user so RLS applies; one round trip per turn phase. Since Phase 2 the Worker uses PostgREST's client on its own instead of all of `supabase-js`: it needs nothing else yet. Storage access is added in Phase 6. |
| Auth | **Supabase Auth**: GitHub + Google OAuth first; email/password once a free SMTP provider is verified | Built-in SMTP only sends 2 emails/hour, and only to team addresses. The browser uses `@supabase/auth-js` directly (PKCE). |
| Bot protection | **Cloudflare Turnstile** (free) on onboarding, verified by the Worker | Stops scripted signups from draining shared quotas. Supabase's CAPTCHA integration doesn't cover OAuth sign-ins. |
| File storage | **Supabase Storage** (private buckets, signed upload URLs) | 1 GB free, no card. R2 is avoided because it can bill. |
| AI providers | **Groq**, **Workers AI**, **Gemini (opt-in)**, **Ollama (dev)** | See §2. |
| Embeddings | **EmbeddingGemma 2** (Workers AI) → 512-dim `halfvec` | Multilingual, ~65M free tokens/day, no training on inputs, open weights. |
| Reranking | **bge-reranker-base** (Workers AI) | Nearly free in neurons (at most ≈ 3 a turn). Used in every language: a passage it scores low still reaches the answer when its embedding similarity is high, which covers the languages it doesn't know (measured: sure of Chinese and Hindi, blind to Tamil and Spanish; ARCHITECTURE §9). |
| Web search | **Tavily → Exa → Firecrawl → Wikipedia** | All renew monthly with no card, so they stop rather than bill. |
| Page extraction | **HTMLRewriter** (built in) → `toMarkdown()` (PDF/Office) → keyless Jina Reader (JS pages) | Fits the 10 ms CPU budget; no quota for the main path. |
| Document parsing | **Browser**: pdfjs-dist (Apache-2.0), mammoth (BSD-2), papaparse (MIT); fallback `toMarkdown()` | Page-accurate citations, zero server CPU. |
| Speech | Groq Whisper → Workers AI Whisper (STT); **browser SpeechSynthesis** (TTS) | Free STT with fallback; TTS costs nothing locally. |
| Code execution | **Pyodide** (MPL-2.0) and **quickjs-emscripten** (MIT) in a browser Web Worker | Users can run code with zero server attack surface. |
| Testing | **Vitest** (with **happy-dom** + **Testing Library** for hooks and components), **@cloudflare/vitest-plugin** (renamed from vitest-pool-workers), **Playwright** + **axe-core**, **pgTAP** (`supabase test db`) | Unit, Worker-runtime integration, E2E + accessibility, and database RLS tests. |
| Code quality | ESLint (flat config, typescript-eslint strict) + Prettier (+ Tailwind plugin); `tsc --noEmit` | As specified. |
| CI/CD | **GitHub Actions** (Linux runners), **gitleaks** CLI, Dependabot | Fits the free CI credit; secret scanning. |
| Observability | **Workers Logs** (0.5 GB/day, 7-day retention) + structured JSON logs + W3C trace ids + DB-backed usage metrics | OpenTelemetry *semantic conventions* without shipping a heavy SDK into a 10 ms CPU budget. OTLP export can be added later. |
| Local dev | `next dev`, `wrangler dev`, Supabase in Docker, Ollama | Everything runs locally; Workers AI calls go to your free account. |

## 2. AI model registry (initial)

Models are grouped into **logical families**. When the same open model is served by two providers, the router fails over between them **without changing model behaviour**.

| Family | Providers (in preference order) | Strengths | Typical use |
|---|---|---|---|
| `gpt-oss-120b` | Groq → Workers AI | Strongest free open model; tools; 128K context | Default "balanced/reasoning" chat, agent planning |
| `gpt-oss-20b` | Groq → Workers AI | Fast, tools | Short chats, query rewriting, memory extraction |
| `qwen3.8-27b` | Groq *(preview)* | Parallel tool calls | Multi-tool agent steps |
| `gemma-4-26b-a4b` | Workers AI | **Vision**, 256K context, cheap | Image questions, long documents when Groq TPM is tight |
| `glm-4.7-flash` | Workers AI | Cheap, tools | Overflow chat capacity |
| `granite-4.0-h-micro` | Workers AI | Cheapest (~1,200 turns/day) | Titles, classification, summaries |
| `gemini-3.8-flash` / `gemini-3.5-flash-lite` / `gemini-4-hydrogen` | Gemini *(opt-in, never with private context)* | 1M context, multimodal | Extra capacity and long public-context tasks for consenting users |
| `qwen3:8b` / `gemma4:e4b` | Ollama *(dev only)* | Unlimited local | Development, evaluation judge |

| Service model | Provider | Notes |
|---|---|---|
| `embeddinggemma-2@512` | Workers AI | Standard embedding; the model id and dimension are stored on every vector |
| `bge-reranker-base` | Workers AI | The 20 passages a document search returns |
| `whisper-large-v3-turbo` | Groq → Workers AI | Speech-to-text |
| `gpt-oss-safeguard-20b` | Groq | Optional policy check on *flagged* content only (3 RPM) |

Model IDs and limits are data, not code: they live in a typed registry seeded from FREE_TIER_MATRIX, can be overridden by an admin, and are validated daily against each provider's model list so deprecations get caught.

## 3. Hosting topology

```
Browser ──► https://nexus-ai.<account>.workers.dev
              ├─ /*      static Next.js export (Workers static assets: free, unlimited, no CPU)
              └─ /api/*  API Worker (Hono) ──► Supabase · Groq · Gemini · search APIs
                                       └────► Workers AI · Durable Objects (bindings)
```

- **One origin** for UI and API: no CORS, no preflight requests eating the 100k/day budget, simpler security headers.
- **Conversation URLs use a query parameter** (`/?c=<conversation-id>`): a static export can only prerender known paths, so one pre-built page reads the id on the client. There's no server rendering, so there's no SSR CPU cost.
- The same static build can also deploy to Vercel (e.g. for PR preview links while non-commercial). Nothing Vercel-specific is used.

## 4. Living within the CPU limits

The Free Worker gets 10 ms of CPU per request, but **time spent waiting on network I/O is free**. The Phase 1 spike measured both on your free account (FREE_TIER_MATRIX §6). It settled the design:

- **Chat turns run in a Durable Object (ADR-015).**
  - Streaming a 1K-token answer through the Worker cost 10–39 ms of CPU (median), and Cloudflare cut some of those streams off mid-answer.
  - A `TurnRunner` object, one per conversation, streamed 1K tokens in 26 ms, and 4K tokens with batched writes in 32–41 ms, with no cut-offs. Its CPU limit is far larger: a 9.3 s request completed.
  - The Worker only verifies the JWT (≈ 1 ms), checks the limiter (≈ 0–1 ms) and relays the stream (0–1 ms).
- **One write per network read, not per token.** Batching the stream writes cut CPU by about 3×.
- **One database round trip per phase:**
  - `begin_turn` inserts the user message and returns the thread, summary, preferences and retrieval candidates;
  - `finalize_turn` stores the assistant message, citations, usage and counters.

  Postgres does the joins, sorting and scoring.
- **Embeddings, reranking and document conversion** run on Cloudflare's side through bindings, not in our isolate. One embedding call for 64 passages cost the Worker 5–6 ms.
- **Validate untrusted input with Zod; trust our own RPC output shapes** (typed, tested), so large internal payloads aren't parsed twice.
- **No PDF parsing, SSR or tokenizer bundles** in the Worker.
- **Fallback:** if Durable Object limits change, chat turns and agent steps move to **Supabase Edge Functions** (2 s CPU, 150 s wall, free). `packages/core` is runtime-agnostic, so either move is an adapter change, not a rewrite.

## 5. Deviations from the original brief (and why)

| Brief said | We chose | Reason |
|---|---|---|
| Python + FastAPI backend (first table) | TypeScript on Workers | The master directive specifies Workers. A free FastAPI host would sleep or be time-limited. |
| Sentence Transformers for embeddings | EmbeddingGemma 2 on Workers AI | The same class of model, hosted free (no server RAM to pay for); multilingual; no training on inputs. |
| LlamaIndex / LangGraph | Custom orchestration | Full control of prompts, budgets and tracing; smaller bundle; directive says frameworks only where they clearly help. |
| Upstash Redis for cache/rate limits | Durable Objects (+ Postgres counters) | No external subrequests, atomic, larger free allowance, and no card-triggered billing. Upstash also deletes idle free databases. |
| Vercel for the frontend | Cloudflare Workers static assets (Vercel-compatible build) | Hobby is non-commercial only and pauses accounts for 30 days on overage. Static assets are free and unlimited, on the same origin as the API. |
| Gemini as primary model | Groq + Workers AI primary; Gemini opt-in | Gemini's free tier trains on inputs and allows human review, bars EEA/UK/CH users, and has unpublished limits. |
| OpenTelemetry (SDK) | OTel conventions + Workers Logs | Same trace semantics without SDK CPU cost; export can be added later. |
| `embeddings` table | Inline `halfvec` columns | Fewer joins and less storage (DATABASE_DESIGN §3.4). |

## 6. Dependency budget

- **Worker bundle target: < 1 MB** (startup must finish within 1 s; smaller means faster cold starts). Allowed runtime deps: `hono`, `@hono/zod-openapi`, `zod`, `jose`, `@supabase/supabase-js` (or its sub-clients). Every addition needs a reason in the PR.
  - *Measured in Phase 2:* **582 KiB minified, 137 KiB gzipped**, now with `jose` and `@supabase/postgrest-js`.
  - *Measured in Phase 1:* **528 KiB minified, 119 KiB gzipped**. Zod is most of it: its 64 bundled error-message locales (364 KiB before minification) are pulled in although we use none. Trimming them is a Phase 12 item. Local startup profiling showed ~32 ms. On Cloudflare, the larger, unminified spike bundle (814 KiB, 131 KiB gzipped) started in 24 ms, far inside the 1 s limit.
- **Frontend:** heavy modules (pdfjs, mammoth, Shiki grammars, Pyodide) are **lazy-loaded** on the screens that need them; the chat screen's initial JS stays lean.
- **No provider SDKs:** thin `fetch` adapters with shared error, usage and streaming handling.
- **Licenses:** permissive only in the Worker bundle (MIT/BSD/Apache/ISC). Pyodide (MPL-2.0) runs unmodified in the browser.

### Pinned toolchain (Phase 1, 2026-12-11)

All versions are exact (no `^`), and pnpm's supply-chain gate holds back anything published in the last day unless it is listed in `pnpm-workspace.yaml`. Where we are not on the newest major, this is why:

| Package | Version | Why not newer |
|---|---|---|
| TypeScript | 6.0.3 | TS 7 (the native port) is out, but typescript-eslint and the Next.js tooling support `< 6.1`. |
| Hono | 4.13.24 | Hono 5 shipped days ago and `@hono/zod-openapi` 1.6.4 is tested against Hono 4. |
| Next.js / React | 16.5.1 / 19.3.1 | Latest. |
| Vitest | 5.1.2 | Latest; `@cloudflare/vitest-plugin` 1.11.3 supports it. |
| happy-dom / Testing Library (React, DOM) | 21.0.4 / 16.3.3, 10.4.2 | Latest. |
| Wrangler / workerd | 4.173.1 / 1.20261208.1 | Latest. Cloudflare now also promotes a separate `cf` CLI; Wrangler remains fully supported for Workers, so we don't add a second CLI. |
| ESLint / typescript-eslint | 10.16.0 / 8.75.0 | Latest. |
| Playwright | 1.66.0 | Latest. |

**Known upstream bug (worked around):** on Windows, Next.js 16.5.1's static export writes segment-prefetch files into nested folders (it builds the file name from a backslash path), while the client requests flat names, so prefetches 404. `apps/web/scripts/postbuild.ts` moves them to the flat names; on Linux it finds nothing to move.

## 7. Configuration & secrets

| Where | Variables (names only; values never committed) |
|---|---|
| Web (public, baked into the static build) | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` |
| API Worker (secrets via `wrangler secret put`; local `.dev.vars`) | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `TURNSTILE_SECRET_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `LOG_HMAC_KEY`, later `BYOK_ENCRYPTION_KEY` |
| API Worker bindings (`wrangler.jsonc`) | `AI` (Workers AI), `ASSETS` (static UI), `QUOTA` + `USER_LIMITER` (Durable Objects), cron schedules (≤ 3 of the account's 5) |
| GitHub Actions secrets | `CLOUDFLARE_API_TOKEN` (Workers-edit scope only), `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD`, `BACKUP_PUBLIC_KEY` |

`.env.example` / `.dev.vars.example` files document every variable. The web build stops if a secret shows up in its output (`apps/web/scripts/leak-guard.ts`).
