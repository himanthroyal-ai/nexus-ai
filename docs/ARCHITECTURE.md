# NEXUS AI — System Architecture

> Status: **Phase 0 — awaiting approval.** Companion docs: [TECH_STACK](TECH_STACK.md) · [FREE_TIER_MATRIX](FREE_TIER_MATRIX.md) · [DATABASE_DESIGN](DATABASE_DESIGN.md) · [SECURITY](SECURITY.md) · [UI_DESIGN](UI_DESIGN.md) · [IMPLEMENTATION_ROADMAP](IMPLEMENTATION_ROADMAP.md)

## 1. What we are building

NEXUS AI is a multi-user AI assistant whose intelligence comes from **its own orchestration layer**: routing, memory, retrieval, agents and verification wrapped around interchangeable free-tier models. The models are replaceable parts; the orchestration is the product.

**Quality priorities** (when they conflict, the higher one wins):
1. **Trustworthy answers.** Grounded, cited and verifiable; the assistant says "not found" rather than inventing.
2. **Isolation and security.** No user can ever see another user's data.
3. **Graceful degradation.** When a free quota runs out, the app keeps working on another provider, or says clearly when capacity returns.
4. **Responsiveness.** The first token arrives fast and the UI never blocks.
5. **$0 operating cost.** A hard constraint, not a trade-off.

**Explicit non-goals:**
- Unlimited users or requests; shared free quotas make that impossible (FREE_TIER_MATRIX §5).
- Server-side execution of user code.
- Real-time multi-user collaboration.
- Native mobile apps.

## 2. System context

```mermaid
flowchart LR
    U([User's browser])
    subgraph CF [Cloudflare · Workers Free]
        ASSETS[Static UI<br/>Next.js export · free & unlimited]
        API[API Worker · /api/*<br/>Hono + core engines]
        DO[(Durable Objects<br/>chat turns · quota · breakers · user limits)]
        CRON[Cron triggers<br/>maintenance]
        WAI[Workers AI<br/>LLMs · embeddings · rerank · STT · toMarkdown]
    end
    subgraph SB [Supabase · Free]
        AUTH[Auth<br/>OAuth · ES256 JWT]
        PG[(Postgres + pgvector<br/>RLS)]
        ST[(Storage)]
    end
    subgraph EXT [External free APIs]
        GROQ[GroqCloud]
        GEM[Gemini · opt-in only]
        SRCH[Search<br/>Tavily → Exa → Firecrawl · Wikipedia]
        WEBP[Public web pages]
    end
    OLL[Ollama<br/>local dev & evals]

    U --> ASSETS
    U -- "sign in (OAuth)" --> AUTH
    U -- "Bearer JWT · REST + SSE · same origin" --> API
    U -- "signed upload URL" --> ST
    API -- "user JWT → RLS" --> PG
    API --> ST
    API -- binding --> WAI
    API -- binding --> DO
    API --> GROQ & GEM & SRCH & WEBP
    CRON --> PG
    API -. dev only .-> OLL
```

**Key choices visible here**
- **One Worker serves both the UI and the API, on one origin.** Static files cost nothing and don't count against the 100k/day request budget. The API is the browser's single entry point for everything except OAuth sign-in and raw file upload.
- **The Worker queries Postgres with the user's own JWT**, so Row Level Security protects data even if API code has a bug. The secret key is quarantined to system tables (SECURITY §3).
- **Cloudflare services are reached through bindings** (Workers AI, Durable Objects). Bindings use a separate 1,000-call budget, keeping the scarce **50 external subrequests** for Supabase, model APIs and search.
- **Uploads go straight from the browser to Storage** via a short-lived signed URL, so large files never touch the Worker.

## 3. Repository and module structure

```
nexus-ai/
├─ apps/
│  ├─ web/                 Next.js (App Router, static export): UI only, no secrets
│  │  ├─ app/              routes: (auth), (app)/c, knowledge, memory, settings, usage, admin
│  │  ├─ features/         chat, composer, knowledge, memory, settings, admin (UI + hooks)
│  │  ├─ lib/              typed API client, SSE reader, Supabase browser client
│  │  └─ workers/          Web Workers: document parsing, Pyodide/QuickJS sandbox
│  └─ api/                 Cloudflare Worker: serves the static UI + /api/*
│     ├─ src/http/         Hono routes (thin), middleware (trace, auth, limits, errors)
│     ├─ src/services/     chat, documents, memory, agents, research, admin
│     ├─ src/adapters/     supabase repos, provider clients, search, fetcher, workers-ai
│     ├─ src/durable/      TurnRunner (chat turns, ADR-015), QuotaCoordinator, UserLimiter
│     └─ src/cron/         scheduled jobs (thin: they call SQL functions)
├─ packages/
│  ├─ core/                runtime-agnostic engines (pure TS, no I/O), see §4
│  ├─ shared/              Zod API contracts, SSE event types, error codes
│  └─ eval/                datasets (JSONL), runners, metrics, reports
├─ supabase/               migrations/, seed.sql, tests/ (pgTAP), config.toml
└─ docs/
```

**Ports and adapters.** `packages/core` holds all decision-making logic and depends only on interfaces: `ChatModel`, `EmbeddingModel`, `Reranker`, `SearchProvider`, `PageFetcher`, `Repositories`, `QuotaStore`, `Clock`, `Tracer`. Three things plug into them:
- `apps/api` supplies the real implementations.
- Tests supply fakes.
- `packages/eval` supplies live ones.

That gives four benefits:
- Every engine is unit-testable without network access.
- The same chunker runs in the browser and the Worker.
- Providers can be swapped freely.
- The engines don't depend on where they run. Chat turns run inside a Durable Object (ADR-015) and could move again if platform limits change.

## 4. The engines (`packages/core`)

| Engine | Responsibility | Main parts |
|---|---|---|
| **conversation** | Assembling each turn | Token estimator (script-aware, calibrated against provider-reported usage), context budgeter, follow-up detector and query rewriter, rolling summarizer policy, branch/thread utilities |
| **router** | Picking the model for each call | Capability registry, model families, heuristic task classifier, consent/region/privacy filter, scorer, circuit breaker, fallback planner |
| **memory** | Long-term personalization | Memory policy, extraction prompt + parser, dedupe/supersede, relevance scorer, expiry rules |
| **rag** | Grounded answers over documents | Parser interface, structure-aware chunker, RRF fusion, rerank orchestration, context assembler, citation validator |
| **agent** | Multi-step tasks with tools | Tool registry, planner, executor loop, argument/result validators, reflection/verification, budgets, approval gates, continuation |
| **research** | Web-grounded answers | Query planner, URL canonicalization/dedupe, source quality scoring, extract-and-cite pipeline |
| **multimodal** | Non-text inputs | Capability-gated extension points: images, audio transcription, speech output, structured extraction |
| **personalization** | Per-user behaviour | Instruction layering (system → project → user), style/language adapters |
| **security** | Shared guards | Untrusted-content normalizer, injection detector, SSRF URL validator, output link/image policy, subrequest budget guard |
| **prompts** | Versioned templates | Each prompt has an id + version, recorded on every message for reproducibility |

## 5. Core request flows

### 5.1 A chat turn (streaming)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant W as API Worker
    participant T as TurnRunner (Durable Object, one per conversation)
    participant DO as Quota & limiter objects
    participant AI as Workers AI (binding)
    participant DB as Supabase (RLS)
    participant M as Chat model (router-selected)

    B->>W: POST /api/v1/conversations/:id/messages (Bearer JWT)
    W->>W: verify JWT (module-cached JWKS) · validate body
    W->>DO: per-user limiter check
    W->>T: forward the turn with the verified user JWT
    T->>AI: embed(user message)  [follow-ups: rewrite first, see below]
    T->>DB: begin_turn RPC → inserts user msg + placeholder,<br/>returns thread, summary, prefs, memory & chunk candidates
    T->>AI: rerank chunk candidates [if documents in scope]
    T->>T: build context within token budget (core.conversation)
    T->>DO: reserve quota for the ranked model candidates (core.router)
    T->>M: title request (side model, untitled chats only), alongside the answer
    T->>M: stream completion
    loop each network read
        M-->>T: deltas
        T-->>W: SSE deltas, one write per read
        W-->>B: relayed unchanged (no per-chunk work in the Worker)
    end
    T->>DB: finalize_turn RPC (msg, citations, usage, counters)
    T-->>B: SSE citations · checks · title · usage · done (relayed by W)
    T->>DO: reconcile actual token usage
    T->>T: budgeted post-turn jobs: rolling summary, memory extraction (selective)
```

**Why a Durable Object runs the turn (ADR-015).** A Free Worker has 10 ms of CPU per request. Streaming a 1K-token answer through it cost 10–39 ms (medians: 39 ms with one write per token, 10–13 ms batched), and Cloudflare cut some of those streams off mid-answer. The TurnRunner object has a far larger CPU limit. It streamed 1K tokens in 26 ms, and 4K tokens with batched writes in 32–41 ms, with no cut-offs. The relaying Worker used 0–1 ms (FREE_TIER_MATRIX §6). The design has five rules:
- **Turns are serialized.** There is one object per conversation, and it refuses a second turn while one is running. So a conversation never runs two turns at once.
- **The object is never reachable from the internet.** Only the Worker can call it, through its binding.
- **The object queries the database with the user's own JWT,** so Row Level Security still applies to every query.
- **The object batches its stream writes,** one per network read rather than one per token.
- **The Worker never parses the stream;** it only relays it.

**Behaviours**
- **Follow-up understanding.** If the message depends on earlier turns ("and the second one?"), the thread is loaded first. A fast model then rewrites the message into a standalone query before embedding and retrieval: one extra cheap call, only when needed.
- **Stop generation.** The browser aborts the fetch, which cancels the Worker's relay and with it the TurnRunner's stream. The object then aborts the upstream request and saves the partial answer as `cancelled`. Phase 3 tests must prove this cancellation chain end to end.
- **Interrupted streams.** A stream that ends without a `done` event (dropped connection, platform limit) is shown as interrupted, with **Retry**. HTTP 200 alone doesn't mean the answer arrived complete: the spike saw cut-off streams that still returned 200.
- **Edit / regenerate.** Each creates a sibling node in the message tree and moves `active_leaf_id`. The old branch stays navigable (`‹ 2/3 ›`).
- **Automatic titles.** While a chat has no title, each turn asks a side model to name it from the first message, in parallel with the answer. The title is saved only if the chat is still untitled, so a rename by the user always wins. The end of the turn waits at most 3 s for it and sends it as a `title` event, among the closing events before `done`. A chat that is still untitled when its next turn starts gets another try.
- **Saved before `done`.** `finalize_turn` runs before the closing events, so a reload shows exactly what the stream showed.
- **Fallback.** If the chosen model fails *before the first token* (429, 5xx, timeout), the router tries the next candidate, preferring the **same model family on another provider** (e.g. gpt-oss-120b on Groq → Workers AI), and records `outcome = fallback`. After tokens have streamed, models are never swapped silently: the user gets an honest error and a **Retry** button.

**Per-turn budget** (simple path; limits from FREE_TIER_MATRIX §4.1):

| Step | External subrequests (limit 50) | Binding calls (limit 1,000) |
|---|---|---|
| JWT verification (JWKS cached) | 0 (1 on cache refresh) | — |
| Limiter + quota reserve/reconcile | — | 3 |
| Embed query, rerank | — | 1–2 |
| `begin_turn` + `finalize_turn` RPCs | 2 | — |
| Model stream (+ fallbacks) | 1 (+1–2) | or 1 if Workers AI |
| Title (first turn) / memory extraction (selective) | 0–4 | 0–1 |
| **Typical total** | **≈ 3–8** | **≈ 5–7** |

**CPU budget** (measured in the Phase 1 spike, FREE_TIER_MATRIX §6):
- **The Worker's share is small:**
  - JWT verification ≈ 1 ms typically, 6 ms at worst;
  - limiter 0–1 ms;
  - relay 0–1 ms.

  The limit is 10 ms, and I/O wait is free.
- **The TurnRunner does the heavy work:** about 26 ms per 1K streamed tokens, or 32–41 ms per 4K with batched writes, far inside its limit. ADR-015 covers the fallback.

### 5.2 Document ingestion

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant W as API Worker
    participant S as Storage
    participant AI as Workers AI
    participant DB as Postgres

    B->>W: POST /api/v1/documents (name, size, type, sha256)
    W->>W: validate type/size/quota · dedupe by sha256
    W-->>B: document id + signed upload URL
    B->>S: upload original file (≤ 50 MB platform cap; app cap lower)
    B->>B: parse in a Web Worker (per page) → clean → structure-aware chunks (core.rag)
    loop small batches (resumable)
        B->>W: POST /api/v1/documents/:id/chunks
        W->>W: validate sizes/ordinals · normalize untrusted text
        W->>AI: embed batch (EmbeddingGemma 2, 512 dims)
        W->>DB: insert_chunks RPC
    end
    B->>W: POST /api/v1/documents/:id/complete
    W->>DB: status = ready, counts
```

**Why the browser parses:**
- Per-page text gives **page-accurate citations**.
- Parsing uses no Worker CPU. The Free Worker has 10 ms per request, and a multi-page PDF parse would blow far past that.
- Ingestion scales with users instead of with our quota.

**Parsers** are lazy-loaded only when you upload: `pdfjs-dist` in a Web Worker (PDF), `mammoth` (DOCX), `papaparse` (CSV). TXT and MD need none.

**Fallback:** Workers AI `toMarkdown()` converts PDF, DOCX, XLSX, ODT and CSV on Cloudflare's side, free for non-image formats. It covers clients that can't parse locally, and extra formats.

**Server-side safeguards:**
- The server validates everything it stores and keeps the original file.
- Documents can be **re-indexed server-side** from stored chunk text when the embedding model changes.
- **Batch size.** In the spike, embedding 64 short passages (≈ 2,500 tokens in all) cost the Worker 5–6 ms of CPU. Real chunks are about 500 tokens each and are also validated and inserted, so batches start at **16 chunks** (≈ 8K tokens). Phase 6 measures real batches before raising that.

**CSV files** are profiled (schema, types, stats, sample rows) rather than embedding every row. Numeric questions go to the structured-data tool.

### 5.3 Agent run with approval

```mermaid
stateDiagram-v2
    [*] --> Classify
    Classify --> DirectAnswer: simple
    Classify --> Plan: multi-step
    Plan --> Execute
    Execute --> Validate
    Validate --> Execute: next step / retry (≤ limits)
    Validate --> AwaitApproval: consequential tool
    Validate --> Checkpoint: request budget nearly spent
    Checkpoint --> Execute: client auto-continues (new request)
    AwaitApproval --> Execute: approved (new request resumes run)
    AwaitApproval --> Reflect: denied
    Validate --> Reflect: goal reached or run budget hit
    Reflect --> Answer: verified
    Reflect --> Execute: gap found (≤ 1 extra round)
    Answer --> [*]
    DirectAnswer --> [*]
```

- **Native tool calling** where the model supports it, with a JSON-schema fallback otherwise.
- **Two budgets.**
  - *Per request:* a guard stops at ~40 external subrequests and ≤ 4 steps.
  - *Per run:* a cap on iterations, tool calls and wall-clock time.
- **Continuation.** When a request's budget is nearly spent, the run state is checkpointed in one RPC and the stream emits `continue`; the browser immediately opens the next request. Long research runs therefore never hit the 50-subrequest wall.
- **Recorded and visible.** Every step is recorded (`agent_runs`, `tool_executions`, written in buffered batches) and streamed to the UI timeline.
- **Concurrency.** Parallel page fetches are capped at 4, under the Worker's 6 concurrent connections.

## 6. Streaming protocol (SSE)

The browser uses `POST` with a `fetch` stream, not `EventSource`, because `EventSource` can't send an `Authorization` header. Each event is `event: <type>` followed by JSON `data`, typed in `packages/shared`:

| Event | Payload |
|---|---|
| `meta` | Message ids, conversation id, chosen model/provider, trace id |
| `delta` | Text fragment |
| `step` | Agent timeline update (planning / tool start / tool result summary / verifying) |
| `approval_required` | Run id, tool, exact arguments |
| `continue` | Run id; the client should resume immediately |
| `citations` | `[n]` → source (document/page/snippet, or URL/title) |
| `checks` | Verification results for the trust strip |
| `title` | The chat's new automatic title (see §5.1). The sidebar and the browser tab update at once. |
| `usage` | Tokens, latency, quota-remaining hint |
| `error` | Code, user-safe message, retryable flag, trace id |
| `done` | Final status |

A comment heartbeat every 15 s keeps idle connections open. If the connection drops, the client reloads the persisted message; there's no partial-stream resume in v1.

## 7. Model routing

1. **Hard filters**
   - Required capabilities: tools, vision, JSON, and a context window ≥ estimated prompt + output.
   - Provider enabled and circuit breaker not open.
   - Quota headroom, **including tokens-per-minute** (Groq's 8K TPM means a 6K-token RAG prompt can't go there if the minute is half used).
   - **Privacy and consent** (ADR-016): training-tier providers (Gemini free) only for users who opted in, only for requests from outside the EEA/UK/CH, and never when the prompt contains private context (memories, documents, attachments, transcripts).
2. **Task classification** (heuristics, no extra LLM call): chat · code · long-document · research · vision · side task. Side tasks (title, summary, extraction, rewrite) always go to the cheapest capable model.
3. **Scoring:** `fit(tier) × (0.4·quota_headroom + 0.3·success_rate + 0.2·(1−latency_norm) + 0.1·quality_prior)`. The weights are configuration and get tuned in Phase 12 against measured data.
4. **Model families** (ADR-017): logical models such as `gpt-oss-120b` map to several providers. Fallback prefers the same family, so behaviour stays consistent.
5. **Quota reservation** in a `QuotaCoordinator` Durable Object (one per provider; atomic):
   - Estimated tokens are reserved against per-minute and per-day windows before the call.
   - They are reconciled with provider-reported usage afterwards.
   - A `429` marks the model exhausted until its reset time.
   - **Splitting load across multiple keys or projects is forbidden by provider terms and never done.**
6. **Circuit breaker:** opens after N consecutive failures or an error rate above X% within a window, then half-opens after a cooldown with one probe request.
7. **User choice:** "Auto" uses the router. Picking a specific model pins it, but the router still falls back (with a visible notice) if that model is unavailable.

## 8. Context management

For a model with context window `C` and output reserve `O`, the budget is `C − O − 5% safety`. It's filled in this priority order:

1. System policy + tool schemas (fixed)
2. Project + user custom instructions (≤ 1K tokens)
3. Current user message, whole. Oversized pastes become a temporary document and are retrieved instead.
4. Retrieved document/web context (≤ 35%)
5. Memories (≤ 5%)
6. Rolling conversation summary (≤ 10%)
7. Recent turns, newest first, until the budget is spent

**Summarization:** when unsummarized history exceeds half the budget, the oldest turns are folded into the rolling summary by a cheap model, and `summary_through_id` advances.

**Token estimates** are heuristic, since there are no tokenizer bundles in the Worker. They are **calibrated**: each model's estimate-to-actual ratio is learned from provider-reported usage.

## 9. Memory, RAG and research

### Memory
- **When it runs:** only when a turn contains durable signals (a stated preference, facts about the user, an explicit "remember…"). It uses the cheapest capable model.
- **Filtering:** candidates pass the memory policy (no secrets, PII or transient chatter), are embedded, and are deduped against existing memories; high similarity means merge or supersede.
- **Ranking:** retrieval score = similarity × importance × recency decay × pin boost.
- **Expiry:** episodic memories expire (90 days by default unless reinforced); preferences don't.
- **Privacy:** memories never go to training-tier providers.

### RAG
1. **Hybrid retrieval:** full-text + vector, fused with Reciprocal Rank Fusion (RRF) over the user's selected knowledge bases; top 20–30.
2. **Reranker:** `bge-reranker-base`, which supports only English and Chinese; other languages keep the RRF order.
3. **Neighbour merging.**
4. **Context with `[n]` source ids.**
5. **Answer.**
6. **Citation validator:** every `[n]` must map to a retrieved source, and claims are spot-checked against the quoted passages to produce the "verified x/y" badge.

If retrieval finds nothing relevant, the answer says so instead of guessing.

### Research
**Pipeline:** query decomposition → search API → canonicalize/dedupe URLs → fetch top pages (SSRF-guarded, ≤ 4 in parallel) → extract readable text → rank passages → synthesize with citations.
- Sources are scored on domain type, recency and cross-source agreement.
- URLs only ever come from actual search results.

**Search chain:** Tavily (1,000/mo) → Exa ($10 credit/mo) → Firecrawl (1,000 credits/mo) → Wikipedia REST (no key; CC BY-SA attribution) for entity questions and as the last resort. All renew monthly with no card, so they stop rather than bill. Per-provider counters switch providers *before* a quota runs dry.

**Page extraction:**
- `fetch` + the built-in streaming `HTMLRewriter`, with narrow selectors and a character cap; this fits the CPU budget.
- `toMarkdown()` for linked PDFs and Office files.
- Keyless Jina Reader only for JavaScript-rendered pages.
- Readability + linkedom is avoided in the Worker; estimates put it at 20–40 ms CPU per page.

## 10. Observability and evaluation

- **Tracing:**
  - Every request carries a W3C `traceparent`.
  - Spans for retrieval, routing, model calls and tools use OpenTelemetry GenAI attribute names.
  - Structured JSON logs go to **Workers Logs** (Free: 0.5 GB/day, 7-day retention).
  - Persisted summaries (`model_usage`, `tool_executions`, `agent_runs`) feed the admin dashboard.
- **Metrics:** latency p50/p95 (first token and total), provider error and fallback rates, quota headroom, CPU time per route (from Workers observability), database size against the 500 MB cap.
- **Evaluation (`packages/eval`):**
  - Versioned JSONL datasets and runners covering:
    - retrieval (recall@k, MRR, nDCG);
    - answer correctness;
    - citation accuracy;
    - faithfulness/hallucination;
    - injection attack success rate;
    - memory relevance;
    - tool success rate;
    - latency.
  - **LLM-as-judge runs on local Ollama by default**, so evaluations use no shared free quota.
  - Results are committed as reports, so every improvement is claimed against a measured baseline.

## 11. Environments and deployment

| Environment | UI | API | Data | Models |
|---|---|---|---|---|
| Local | `next dev` | `wrangler dev` | Supabase in Docker | Ollama + your free API keys (Workers AI calls count against your daily neurons) |
| CI | static build + Playwright | Workers test pool | Supabase in Docker (migrations + pgTAP), only when DB code changes | Fakes; live smoke tests on demand |
| Production | Worker static assets | Same Worker, `/api/*` (`*.workers.dev`, free) | Supabase Free project (Singapore, `ap-southeast-1`: next to the TurnRunner, which runs where the spike's requests landed) | Groq, Workers AI, Gemini (opt-in) |

**Scheduled jobs.** These use ≤ 3 of the account's 5 cron triggers. Cron also gets only 10 ms of CPU, so each job just calls a SQL function.
- **Hourly:** usage rollups.
- **Daily:**
  - memory expiry and log retention;
  - orphaned-file cleanup;
  - model-registry validation against provider model lists;
  - a real database query that prevents free-project pausing.
- **Every 15 minutes:** cheap provider health probes (metadata calls, never completions).

**Backups.** Supabase Free has none, so a nightly GitHub Actions job runs `supabase db dump`, encrypts the dump with a public key whose private half only you hold, and keeps it as a short-retention artifact.

## 12. Bottlenecks and free-tier limitations

| Constraint | Limit | Design response |
|---|---|---|
| Worker CPU | **10 ms/request** (I/O wait excluded; enforced intermittently) | The Worker only authenticates, limits and relays (measured: JWT ≈ 1 ms, 6 ms at worst; limiter and relay 0–1 ms each). Chat turns run in the TurnRunner Durable Object (ADR-015). Bindings for AI work; browser-side parsing |
| Worker subrequests | **50 external** + 1,000 binding calls; 6 concurrent | 1–2 RPCs per phase, bindings for Cloudflare services, budget guard, agent continuation |
| Shared model quotas | ≈ 300–550 chat turns/day overall without Gemini | Router + quota reservation + fair-share caps + cheapest-model side tasks + optional BYOK |
| Groq tokens/minute | 8K per model | TPM-aware routing; long prompts go to Workers AI or Gemini |
| Workers AI | 10,000 neurons/day | Neuron budget split: embeddings/rerank/STT reserved first, chat gets the rest |
| Web search | ≈ 4,000 searches/month across providers | Provider chain with counters, per-user caps, research mode on demand |
| Database | 500 MB; 2 GB disk read-only at 95% (WAL counts) | `halfvec(512)`, log retention, per-user quotas, size alert at 80% |
| Storage | 1 GB, 50 MB per file | Per-user storage quota; app upload cap below the platform cap |
| Auth email | Built-in SMTP: 2/hour, team addresses only | OAuth-first sign-in (ADR-014) |
| Supabase pausing / backups | Pauses after 7 days idle; no backups | Daily cron activity; nightly encrypted dump |
| Requests/day | 100k Worker API requests/day | Static UI not counted, same-origin (no preflights), no polling |

## 13. Graceful degradation

| Failure | Behaviour |
|---|---|
| One model or provider down or rate-limited | The router falls back (same family first). The trust strip shows the model actually used. |
| All chat providers exhausted | A clear message with the reset time; optional bring-your-own free key. |
| Embeddings unavailable | Keyword-only retrieval (full-text), flagged "reduced retrieval quality"; memory writes deferred. |
| Search providers exhausted | The answer says it has no web results; retry after the reset. |
| Durable Object state unreachable | Fail safe: conservative per-isolate limits, never unlimited. |
| Worker CPU or daily cap hit | The UI (static) still loads; the API returns a clear capacity error; the CPU overrun is logged for the ADR-015 review. A stream cut off mid-answer ends without `done` and is shown as interrupted, with Retry. |
| Database paused, unreachable or near cap | Maintenance or read-only banner; drafts are kept client-side; uploads paused near the cap. |

## 14. Architecture decision records

| ADR | Decision | Why |
|---|---|---|
| 001 | **TypeScript on Cloudflare Workers** (not Python/FastAPI) | The directive specifies it; a true free tier with no sleep; Workers AI and Durable Object bindings. |
| 002 | **Custom orchestration**; no LangChain/LlamaIndex in the core | Control over prompts, budgets and tracing; small bundle; a framework is added only where it measurably helps. |
| 003 | **Thin `fetch` adapters** instead of provider SDKs | Bundle size and CPU; identical error, usage and stream handling across providers. |
| 004 | **Inline `halfvec` embeddings** (no separate `embeddings` table) | No join on the hot path; one RLS policy per entity; less storage. |
| 005 | **Owner-filtered exact vector search** first; HNSW only when measurements call for it | Perfect recall, and no cross-tenant post-filtering problem at free-tier scale. |
| 006 | **User-JWT database access** + quarantined secret key | RLS protects data even when API code is wrong. |
| 007 | **Message tree** | Edit, regenerate and branching without losing history. |
| 008 | **SSE over fetch**, not WebSockets | One-way streaming fits chat; simplest on Workers. |
| 009 | **Browser-side document parsing**, `toMarkdown()` fallback | Page-accurate citations; zero Worker CPU. |
| 010 | **EmbeddingGemma 2 at 512 dims (`halfvec(512)`)** on Workers AI | Multilingual, 8K input, ~65M free tokens/day, no training on inputs, open weights. Gemini embeddings rejected because free-tier inputs may be used for training and human review. |
| 011 | **Durable Objects** for quota, breaker and limiter state (replaces Upstash) | Atomic and consistent; binding calls don't consume external subrequests; no card-triggered billing; no idle deletion. |
| 012 | **Browser-only code execution** (Pyodide/QuickJS in a Web Worker) | Code execution with no server attack surface or cost. |
| 013 | **Static Next.js export served by the API Worker** (replaces Vercel) | Vercel Hobby is non-commercial only and pauses for 30 days on overage. Static assets are free and unlimited; one origin. The build remains Vercel-compatible for PR previews. |
| 014 | **OAuth-first authentication** (GitHub, Google) | Supabase's built-in SMTP sends only 2 emails/hour, to team addresses only. Email/password arrives once a free SMTP provider is verified. |
| 015 | **Chat turns run in a Durable Object** (`TurnRunner`, one per conversation); the Worker authenticates, limits and relays. Decided by the Phase 1 spike (2026-12-11). | On a real Free account, streaming a 1K-token answer through the Worker cost 10–39 ms of CPU (median), against a 10 ms limit, and Cloudflare intermittently cut such streams off mid-answer. A Durable Object did the same work with no cut-offs: it even completed a 9.3 s CPU request. The Worker relaying its stream used 0–1 ms. One object per conversation also gives a single place to refuse a second, overlapping turn. If Durable Object limits change, the fallback is Supabase Edge Functions (2 s CPU, free); the runtime-agnostic core makes either move an adapter change. |
| 016 | **Private-context rule** | Providers whose free tier may train on or human-review inputs (Gemini) never receive memories, documents, attachments or transcripts. They are used only with consent, only outside the EEA/UK/CH, and only for adult users. |
| 017 | **Model families across providers** | The same open model on Groq and Workers AI gives behaviour-preserving failover and doubles the effective quota for that model. |
