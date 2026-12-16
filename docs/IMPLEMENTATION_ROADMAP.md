# NEXUS AI — Implementation Roadmap

> Status: **Phase 0 complete when you approve the architecture.** Each phase ends with a summary (what was built, *actual* test output, files changed, next phase) and waits for your approval before the next one starts.

## How each phase is run

1. Split the phase into small tasks that can each be verified on their own (listed below).
2. Implement one task → write/extend its tests → run them → fix until green → next task.
3. Phase gate: run the full suite (`typecheck`, `lint`, unit, integration, and the phase's E2E/eval checks). Record results in `DEVELOPMENT_STATUS.md`.
4. You review, then commit/push (or ask me to). Nothing is called "done" without passing tests.

**About test doubles:** automated tests use fake providers so CI doesn't burn free quota and stays deterministic. *Production code never returns canned AI responses.* Each provider integration also has a **live smoke test** (`pnpm smoke:live`) that I run against the real API before declaring that integration working.

## Adjustments to the original phase order (accepted 2026-12-11)

- **A minimal real provider lands in Phase 3**, not Phase 4. A streaming chat engine can't be verified without a model. Phase 3 adds one adapter (Groq or Gemini) behind the final provider interface. Phase 4 then adds the other providers, routing, fallback and quota tracking.
- **The UI grows with each phase instead of all in Phase 9.** Phase 1 sets up design tokens and the app shell. Each later phase ships the real screens for its feature. Phase 9 becomes polish, remaining screens, responsiveness and accessibility. This avoids building features nobody can see or test end to end.

## Phases

Size: S ≈ a focused session, M ≈ a few sessions, L ≈ many sessions.

### Phase 0 — Research & planning (complete)
Deliverables: `ARCHITECTURE.md`, `TECH_STACK.md`, `FREE_TIER_MATRIX.md`, `DATABASE_DESIGN.md`, `SECURITY.md`, `IMPLEMENTATION_ROADMAP.md`, `UI_DESIGN.md`, `DEVELOPMENT_STATUS.md`.
Exit: your approval of the architecture.

### Phase 1 — Project foundation · M (complete 2026-12-11)
1. pnpm monorepo: `apps/web` (Next.js static export), `apps/api` (Worker serving the static UI + `/api/*`), `packages/core`, `packages/shared`. (`packages/eval` moves to Phase 5 and `supabase/` to Phase 2, where they get their first content.)
2. Strict TypeScript with a shared base tsconfig (internal packages compiled by their consumers instead of project references); ESLint + Prettier.
3. `packages/shared`: Zod API contracts + SSE event types (single source of truth for web and API).
4. Worker skeleton (Hono + OpenAPI generation), `/api/health`, structured logger, error envelope, trace ids, static-asset serving with an app-shell fallback for dynamic URLs.
5. Next.js skeleton with design tokens (dark/light), fonts, app shell (sidebar/top bar/composer layout with **no dead buttons**).
6. Test infra: Vitest (unit), Workers test pool (API), Playwright (E2E smoke), coverage reporting.
7. `.env.example` / `.dev.vars.example`, `.gitignore`, gitleaks config.
8. GitHub repo + Actions CI (install, typecheck, lint, test, build) on Linux runners.
9. **Runtime spike on your real free Cloudflare account** (throwaway Worker, deleted afterwards). Measure:
   - CPU time of streaming a 1K- and 4K-token answer through our stream pipeline;
   - ES256 JWT verification;
   - a Durable Object round trip, and whether a DO gets 10 ms or 30 s of CPU on Free (the docs contradict each other);
   - whether the Rate Limiting binding works on Free;
   - embedding batch sizes that fit the budget.

   Results go into FREE_TIER_MATRIX §6 and decide ADR-015.

   **Done 2026-12-11.** Streaming through a Free Worker went over its CPU limit and was sometimes cut off, so chat turns run in a `TurnRunner` Durable Object, and the Worker only authenticates, limits and relays (ADR-015).

Exit: all checks green locally **and** in CI; `/api/health` returns 200 under `wrangler dev`; the shell renders in both themes; the Playwright smoke test passes; the spike report is written up with real numbers.

### Phase 2 — Database & authentication · M (complete 2026-12-11)
1. Local Supabase (Docker) + CLI scripts.
2. Migrations for every table in DATABASE_DESIGN (identity, conversations, memory, documents, agents, usage, audit), with constraints, indexes and triggers.
3. RLS policies + Storage policies; pgTAP isolation suite.
4. Sign-in UI: **GitHub + Google OAuth** (PKCE) + Turnstile; 18+ and terms confirmation; onboarding (preferences + plain-language data-policy consent). Email/password is added only if a free custom SMTP provider checks out (Supabase's built-in email reaches team addresses only).
5. Worker JWT verification middleware (`jose`, ES256 JWKS cached at module scope), user-scoped DB client using the new `sb_publishable_`/`sb_secret_` keys, secret-key `system-repo` module, `begin_turn`/`finalize_turn` RPC skeletons.
6. Profiles/preferences API + conversation CRUD persistence.

Exit: migrations apply to a fresh database; RLS suite passes for all tables (two-user tests); auth E2E passes; the API rejects missing, expired and forged tokens (tests).

### Phase 3 — Chat engine · L
1. Provider interface + first real adapter (streaming, cancellation, usage reporting).
2. `TurnRunner` Durable Object (ADR-015), one per conversation. The Worker verifies the JWT, checks limits and forwards the turn. The object runs it and writes the events from each network read as one write. The Worker relays the stream without parsing it.
3. SSE streaming protocol (typed events) and client stream reader. A stream that ends without `done` is shown as interrupted, with Retry: the spike saw cut-off streams that still returned HTTP 200.
4. Message tree: send, edit → branch, regenerate → sibling, branch navigation.
5. Stop generation (client abort → Worker relay → TurnRunner → upstream abort → partial saved as `cancelled`), with a test that proves each link; retry.
6. Context manager: token estimation, budget allocation, rolling summarization, context compression.
7. Auto titles, chat search, pin/rename/delete, project assignment.
8. Chat UI: markdown, code highlighting + copy, streaming rendering, trust strip (model, latency), feedback 👍/👎.

Exit: unit tests for context and branching; a live end-to-end streamed answer from the real provider; E2E covering send, stop, edit, regenerate, branch switch and an interrupted stream.

### Phase 4 — Model provider system · L
1. Adapters: Gemini, Groq, Workers AI, Ollama (+ generic OpenAI-compatible).
2. Capability registry (context window, tools, vision, JSON, data policy, free limits).
3. Router: task classification (heuristic, no extra LLM call), capability filter, **privacy/consent/region filter** (ADR-016, unit-tested for every route), model families across providers (ADR-017), tokens-per-minute-aware quota and health scoring.
4. Resilience: timeouts, retry with jitter, circuit breakers, fallback chain (before the first token), honest errors after it.
5. Quota tracking: global per-provider counters + per-user fair-share caps; usage records and daily rollups.
6. Model picker UI with health and quota; usage meter in the sidebar.

Exit: contract tests per adapter; simulated 429/5xx/timeout tests prove fallback and breakers; quota-exhaustion test; live smoke per configured provider.

### Phase 5 — Memory engine · M
1. Embedding service (standard model/dimension from TECH_STACK).
2. Memory policy + extraction (cheap model, async after the reply, triggered selectively).
3. Dedupe/supersede, relevance scoring (similarity × importance × recency × pin), expiry cron.
4. Retrieval into context with a token cap; "memory used" chip.
5. Memory manager UI (list/search/edit/pin/delete/forget all).

Exit: a labelled extraction set gives measured precision/recall (baseline recorded, not assumed); the isolation test proves user A never sees user B's memories; policy tests confirm secrets and PII are never stored.

### Phase 6 — Document intelligence & RAG · L
1. Upload flow: validation → signed upload URL → Storage.
2. Parsers: PDF, DOCX, TXT, MD, CSV (location per TECH_STACK), cleaning, metadata.
3. Structure-aware chunking (headings, pages, tables) + embeddings in resumable batches.
4. Hybrid retrieval RPC (full-text + vector, RRF) + reranking + metadata filters (KB, document, page).
5. Context assembly with injection normalization; answers with `[n]` citations; citation validator.
6. Knowledge manager UI; citation hover cards; document viewer at page.
7. RAG evaluation set + metrics (recall@k, MRR, citation accuracy, faithfulness).

Exit: all 5 formats parse on the fixture corpus; the eval baseline is recorded; injection-in-document tests pass; deleting a document removes its chunks and Storage object.

### Phase 7 — Agentic system · L
1. Tool registry (schemas, permissions, timeouts) + initial tools: calculator, date/time, document search, KB search, web search adapter, summarizer, structured-data analyzer, code explanation.
2. Planner (task decomposition) + executor (native tool calling, JSON fallback) + validator + reflection/verification.
3. Ceilings: iterations, tool calls, outbound requests, wall-clock; retries.
4. Persistent runs with pause-for-approval and resume; agent timeline UI with approval cards.

Exit: an agent task eval set reports success rate and the baseline is recorded; ceiling and approval tests pass; trace records exist for every step.

### Phase 8 — Web research & multimodal · M
1. Search provider abstraction + primary/fallback providers (per FREE_TIER_MATRIX).
2. Page fetch with SSRF guard + readable-content extraction; dedupe; source quality scoring.
3. Research mode: multi-query → read → synthesize with verified citations.
4. Image input (vision-capable free model), audio transcription, browser text-to-speech.
5. Browser sandbox for running Python/JS code blocks and CSV analysis (opt-in).

Exit: SSRF suite passes; the research eval shows zero fabricated URLs; multimodal smoke tests pass on real providers.

### Phase 9 — Advanced frontend · M
Remaining screens (usage, admin/health, settings depth), the ⌘K palette, responsive layouts, empty/error/quota/offline states, axe accessibility (0 serious violations), visual regression in both themes.

### Phase 10 — Testing & security · M
Full matrix from SECURITY.md §15 plus performance tests; consolidated **TEST_REPORT.md** with passed/failed/unresolved cases.

### Phase 11 — Free deployment · M
- **Hosting:** one Cloudflare Worker serving the static UI, `/api/*` and cron, plus Durable Objects.
- **Database:** Supabase production project (Singapore region, next to the Durable Objects), with migrations applied via CI.
- **Secrets and CI:** secrets per environment; GitHub Actions deploy jobs; nightly encrypted database dump.
- **Smoke tests:** run against production.
- **Cost checklist** (FREE_TIER_MATRIX §7): every dashboard shows the free plan, no payment method on any account, and the quota guard is active.
- **Optional:** Vercel for PR preview links (non-commercial use only).

### Phase 12 — Optimization · M
Measured, before/after: API latency (p50/p95), DB query plans, embedding batching, fewer LLM calls (caching, cheaper models for side tasks), context compression quality, error recovery, plus an operations runbook.

## Accounts you'll need (I'll give exact click-by-click steps when we get there)

**Golden rule: never add a payment method to any of these accounts.**

| When | Account | What it's used for |
|---|---|---|
| Phase 1 | GitHub (you already have the `gh` CLI) | Repository + CI. **Private until the project is complete** (a $12/month free CI credit, blocked rather than billed when used up); made public afterwards, with your go-ahead and a full secret scan first. |
| Phase 1 | Cloudflare (free, no card) ✅ connected | Runtime spike (done); then Workers, Workers AI, Durable Objects, Turnstile |
| Phase 2 | Supabase (free) ✅ account ready | Production DB/Auth/Storage. The project itself is created in Phase 11: until then everything runs on the local stack in Docker, and an idle Free project pauses after 7 days. |
| Phase 2 | GitHub OAuth app for local use | A real sign-in test on your machine |
| Phase 11 | GitHub OAuth app for the live site (Google's client left out for now: docs/RUNBOOK.md §7) | "Sign in with GitHub" in production |
| Phase 3 | GroqCloud (free) | First real model API key |
| Phase 4 | Google AI Studio (optional) | Gemini opt-in provider (never link billing) |
| Phase 8 | Tavily, Exa, Firecrawl (free, no card) | Web search chain |
