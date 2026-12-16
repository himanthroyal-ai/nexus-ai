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

As built through Phase 5:

```
nexus-ai/
├─ apps/
│  ├─ web/                 Next.js (App Router, static export): UI only, no secrets
│  │  ├─ app/              routes: (auth) sign-in, callback, onboarding · (app) overview, chat,
│  │  │                    knowledge, memory · (legal)
│  │  ├─ components/       chat (messages, composer, model picker, Docs, citations, memory chip),
│  │  │                    documents (Knowledge page, uploads, viewer), conversations, memory,
│  │  │                    shell, usage, status, auth, ui (Radix-based primitives)
│  │  ├─ lib/              typed API client, SSE reader, chat state, labels, Supabase Auth client,
│  │  │                    documents (reading files in workers, uploading, the viewer's pdf.js)
│  │  └─ hooks/            health check
│  └─ api/                 Cloudflare Worker: serves the static UI + /api/*
│     ├─ src/routes/       Hono routes (thin), each with its OpenAPI contract
│     ├─ src/middleware/   trace id, auth, security headers, CORS for local development
│     ├─ src/auth/         JWT verification (JWKS), Turnstile
│     ├─ src/db/           Supabase repositories: the user's token for user RPCs, the secret key
│     │                    for system RPCs
│     ├─ src/providers/    model adapters on one OpenAI-compatible base (Groq, Gemini, Ollama),
│     │                    Workers AI (binding), the offline test model, embedders
│     ├─ src/routing/      ModelCoordinator Durable Object (health and quota), the picker's view
│     ├─ src/turn/         TurnRunner Durable Object (ADR-015): routing, fallback, memories,
│     │                    saving a turn
│     └─ src/scheduled.ts  the hourly job (it calls SQL functions)
├─ packages/
│  ├─ core/                runtime-agnostic engines (pure TS, no I/O), see §4: conversation/,
│  │                       models/ (registry, router, health, quota) and memory/ (policy,
│  │                       extraction, ranking) so far
│  ├─ shared/              Zod API contracts, SSE event types, error codes
│  └─ eval/                datasets (JSONL), scoring, runners and committed reports
├─ e2e/                    Playwright tests; *.live.ts run by hand against the real providers
├─ supabase/               migrations/, seed.sql, tests/ (pgTAP), config.jsonc
├─ spikes/runtime/         the Phase 1 CPU spike (its Workers are deleted; the scripts remain)
└─ docs/
```

Added as the phases needed them: Web Workers for document parsing (Phase 6), the code sandbox's frame and worker (`apps/web/lib/sandbox`, Phase 8, §9), and the RAG, agent and research engines in `packages/core` (Phases 6–8). Per-user limits use Cloudflare's Rate Limiting binding instead of a `UserLimiter` Durable Object (§7).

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
    participant L as Rate Limiting binding
    participant T as TurnRunner (Durable Object, one per conversation)
    participant DO as ModelCoordinator (Durable Object)
    participant AI as Workers AI (binding)
    participant DB as Supabase (RLS)
    participant M as Chat model (router-selected)

    B->>W: POST /api/v1/conversations/:id/messages (Bearer JWT)
    W->>W: verify JWT (module-cached JWKS) · validate body
    W->>L: per-user limit (10 answers a minute)
    W->>T: forward the turn with the verified user JWT
    T->>DO: read model health and quota (≤ 1 s)
    T->>AI: embed(user message)  [memory on, or Docs on]
    T->>DB: begin_turn RPC (with today's free capacity left) → inserts user msg + placeholder,<br/>returns thread, summary, prefs, memory candidates
    T->>DB: hybrid_search_chunks RPC [Docs on], beside begin_turn: 20 candidate passages
    T->>AI: rerank the candidates [Docs on], once begin_turn has saved the message
    T->>T: build context within token budget (core.conversation)
    T->>DO: reserve each call's estimated tokens as it starts (not awaited)
    T->>M: title request (side model, untitled chats only), alongside the answer
    T->>M: stream completion
    loop each network read
        M-->>T: deltas
        T-->>W: SSE deltas, one write per read
        W-->>B: relayed unchanged (no per-chunk work in the Worker)
    end
    T->>T: check the citations against the passages in the prompt [Docs on]
    T->>DB: finalize_turn RPC (msg, citations, checks, usage, counters)
    T-->>B: SSE revised · citations · checks · title · memories · usage · done (relayed by W)
    T->>DO: report the calls: outcomes for the breakers, reported tokens for the reservations
    T->>T: budgeted post-turn jobs: rolling summary, memory extraction (selective)
```

**Why a Durable Object runs the turn (ADR-015).** A Free Worker has 10 ms of CPU per request. Streaming a 1K-token answer through it cost 10–39 ms (medians: 39 ms with one write per token, 10–13 ms batched), and Cloudflare cut some of those streams off mid-answer. The TurnRunner object has a far larger CPU limit. It streamed 1K tokens in 26 ms, and 4K tokens with batched writes in 32–41 ms, with no cut-offs. The relaying Worker used 0–1 ms (FREE_TIER_MATRIX §6). The design has five rules:
- **Turns are serialized.** There is one object per conversation, and it refuses a second turn while one is running. So a conversation never runs two turns at once.
- **The object is never reachable from the internet.** Only the Worker can call it, through its binding.
- **The object queries the database with the user's own JWT,** so Row Level Security still applies to every query.
- **The object batches its stream writes,** one per network read rather than one per token.
- **The Worker never parses the stream;** it only relays it.

**Behaviours**
- **Follow-up understanding** (not built yet). If the message depends on earlier turns ("and the second one?"), the thread is loaded first. A fast model then rewrites the message into a standalone query before embedding and retrieval: one extra cheap call, only when needed. Phase 6 searches with the message as written. Its evaluation found that 1 of 6 follow-ups loses its passage that way and none does when searched after the question before, so Phase 7 adds this, measured on those follow-ups and on messages that change the subject (DEVELOPMENT_STATUS, deviation 30).
- **Stop generation.** The browser aborts the fetch, which cancels the Worker's relay and with it the TurnRunner's stream. The object then aborts the upstream request and saves the partial answer as `cancelled`. Phase 3 tests must prove this cancellation chain end to end.
- **Interrupted streams.** A stream that ends without a `done` event (dropped connection, platform limit) is shown as interrupted, with **Retry**. HTTP 200 alone doesn't mean the answer arrived complete: the spike saw cut-off streams that still returned 200.
- **Edit / regenerate.** Each creates a sibling node in the message tree and moves `active_leaf_id`. The old branch stays navigable (`‹ 2/3 ›`).
- **Automatic titles.** While a chat has no title, each turn asks a side model to name it from the first message with a topic, in parallel with the answer. *(Phase 12)* A chat of greetings only ("hi", "good morning") waits for one, with no call (`titleSource`). Sentences that try to choose the title or speak as the system are left out before the model reads the message, which comes fenced as data (`titleText`, prompt `title@2`). The title is saved only if the chat is still untitled, so a rename by the user always wins. The end of the turn waits at most 3 s for it and sends it as a `title` event, among the closing events before `done`. A chat that is still untitled when its next turn starts gets another try.
- **Saved before `done`.** `finalize_turn` runs before the closing events, so a reload shows exactly what the stream showed.
- **Fallback.** If the chosen model fails *before the first token*, the turn moves down the router's list, which puts the **same model family on another provider** next (e.g. gpt-oss-120b on Groq → Workers AI), and a `fallback` event tells the user. An outage (5xx, a dropped connection) or an unreadable reply first earns the same model one more try, after a random 250–750 ms pause; a rate limit, a timeout or a refusal moves on at once. One answer makes at most 4 calls, and none starts 45 s or more after the turn began. Each failed call is recorded in `model_usage` with no tokens, and the answer's own row says `outcome = fallback` and which model it replaced. After tokens have streamed, models are never swapped silently: the user gets an honest error and a **Retry** button.

**Per-turn budget** (simple path; limits from FREE_TIER_MATRIX §4.1):

| Step | External subrequests (limit 50) | Binding calls (limit 1,000) |
|---|---|---|
| JWT verification (JWKS cached) | 0 (1 on cache refresh) | — |
| Limiter; model health and quota (read, reserve per call, report) | — | 4–5 |
| Embed query, rerank | — | 1–2 |
| `begin_turn` + `finalize_turn` RPCs, and the document search with Docs on | 2–3 | — |
| Model stream (+ fallbacks) | 1 (+1–2) | or 1 if Workers AI |
| Title (first turn) / memory extraction (selective) | 0–4 | 0–1 |
| **Typical total** | **≈ 3–8** | **≈ 5–9** |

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

    B->>B: parse in a Web Worker (per page) → clean → structure-aware chunks (core.rag)
    B->>W: POST /api/v1/documents (name, size, type, sha256, chunk count)
    W->>W: validate type/size · clean title and filename
    W->>DB: create_document RPC (limits · dedupe by sha256)
    W-->>B: document + one-time signed upload URL (or what to resume)
    B->>S: upload original file (≤ 20 MB; can't replace a file)
    loop batches of ≤ 16, one at a time per document (resumable)
        B->>W: POST /api/v1/documents/:id/chunks
        W->>W: validate · normalize untrusted text · mark instruction-like passages
        W->>DB: claim_document_chunks RPC (passages still missing · 30 s claim)
        W->>AI: embed the missing ones (EmbeddingGemma 2, 512 dims)
        W->>DB: insert_document_chunks RPC (ends the claim)
    end
    B->>W: POST /api/v1/documents/:id/complete
    W->>S: size, type and first bytes of the file that arrived
    W->>DB: finish_document RPC (status = ready, counts), or fail_document + delete the file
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
- **Batch size.** In the spike, embedding 64 short passages (≈ 2,500 tokens in all) cost the Worker 5–6 ms of CPU. Real chunks are about 500 tokens each and are also validated and inserted, so batches start at **16 chunks** (≈ 8K tokens). In Phase 6 the heaviest batch (16 passages of 8,000 characters) took about 2 ms to validate, clean, check and package on a laptop; Phase 11 measures it in production before raising the size.
- **Each passage is embedded once.** A batch first claims its document (DATABASE_DESIGN §11), so resending a batch, or sending two at once, can't spend the shared embedding allowance twice.
- **Deleting** removes the document through the server, with an audit entry, then its file. An hourly job deletes uploads left unfinished for a day and any file no document owns.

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

- **Classify costs no model call.** A check of the message (`chooseTools`) picks the tools its turn may offer: arithmetic (in digits of any script, and quantities to convert), dates, code, a memory the user asks for (not a question about what NEXUS remembers), a change to a knowledge base, and the document tools whenever Docs is on (the CSV query for rows and totals, and the calculator for a share of them). Words inside code ask for nothing. A turn offered none is answered directly, in one call, as before. One offered tools is answered by a model that can call them, with room kept for their results; when none is ready, it is answered directly too.
- **Native tool calling** where the model supports it, with a JSON-schema fallback otherwise.
- **Two budgets.**
  - *Per request:* at most 48 outbound requests (the Worker's limit is 50) and 75 seconds, of which a new turn keeps 26 requests for its own work and a resumed one 17; and at most 4 model replies.
  - *Per run:* 8 replies, 12 tool calls, 30 outbound requests and 3 minutes of work (waiting for the user doesn't count).
- **Continuation.** When a request can't afford the run's next step, the run state is checkpointed in one RPC and the stream emits `continue`, then `done` (paused); the browser immediately opens the next request. Long research runs therefore never hit the 50-subrequest wall.
- **An answer with tools off.** A run at one of its ceilings, or out of room for results, answers with tools off. It is given its results alone, in one message from the app, and told plainly that no more tools can run. Shown its own calls with no tools on offer, gpt-oss on Workers AI called a tool again and the call was lost, leaving an empty reply (11 times in 12, live, 2026-12-14); given the results alone, it answered each time. A reply with nothing in it goes to the next model the router listed, not to the same one again.
- **The model's notes, left out.** gpt-oss writes OpenAI's harmony format, one message per channel: reasoning on `analysis`, tool calls and *preambles* on `commentary`, the answer on `final`. vLLM, which serves it on Workers AI, streams a preamble as if it were the answer, so with tools off the model's notes to itself ("We have limited data… So answer with 1913 citing [1].") reached the user glued to its answer: 4 times in 12, live (2026-12-14), and rewording the prompt didn't stop it. Asked for each chunk's token ids (`return_token_ids`), Workers AI shows which channel each message is on, and the adapter leaves out the text of commentary messages (`hidePreambles`); tool calls are unchanged. Asking for the whole reply instead of a stream also helped, but only with the vLLM version Workers AI runs now: newer versions show preambles in whole replies too. `pnpm test:live` checks that Workers AI still sends the ids, and `pnpm e2e:live` that the web answer has no notes glued to it. Groq sends no ids; its gpt-oss answers kept their notes apart in the live checks (3 of 3).
- **Carrying a run on.** The next request is `POST /api/v1/conversations/{id}/runs/{runId}`: with no body after `continue`, or with `{ "decision": "approve" | "deny" }` after `approval_required`. `resume_agent_run` takes a decision once, only for the run's owner and in its own conversation, and returns the run with the turn's context, so the run carries on with the same tools, passages (under the same numbers), memories and room.
- **Recorded and visible.** Every step is recorded (`agent_runs`, `tool_executions`, written in buffered batches) and streamed to the UI timeline.
- **Concurrency.** Parallel page fetches are capped at 4, under the Worker's 6 concurrent connections.

## 6. Streaming protocol (SSE)

The browser uses `POST` with a `fetch` stream, not `EventSource`, because `EventSource` can't send an `Authorization` header. Each event is `event: <type>` followed by JSON `data`, typed in `packages/shared`:

| Event | Payload |
|---|---|
| `meta` | Message ids, conversation id, chosen model/provider (absent when no model can answer), trace id |
| `fallback` | Another model writes the answer, before its first word: the new model, the one it replaced, and why (§5.1, §7) |
| `delta` | Text fragment |
| `step` | Agent timeline update: run id, step number, kind (`plan`, `tool` or `check`), the tool, its status (running, awaiting approval, succeeded, failed, denied, timed out, cancelled), a one-line summary, and its input, output, error and latency. A later event for the same number replaces it. |
| `approval_required` | Run id, step, tool, the exact action in words, and its arguments. The stream then ends (`done`, paused). |
| `continue` | Run id; the client should carry the run on immediately (§5.3). The stream then ends (`done`, paused). |
| `revised` | The answer's text as saved, when it differs from the deltas: marks that cited no passage were removed, and each mark is written as `[n]` (§9) |
| `citations` | `[n]` → source (document/page/snippet, or URL/title), and whether what the answer says with it was found in it (`verified`) |
| `checks` | What the server checked, for the trust strip: the passages used, citations checked, citations removed, passages that read like instructions, a search by words only, and the answer's numbers against what the tools found |
| `title` | The chat's new automatic title (see §5.1). The sidebar and the browser tab update at once. |
| `memories` | The memories the answer used (§9), with the answer's end: the "memory used" chip lists them |
| `usage` | Tokens, latency, quota-remaining hint |
| `error` | Code, user-safe message, retryable flag, trace id |
| `done` | Final status: `complete`, `cancelled`, `error`, or `paused` (a run waits for approval, or carries on in the next request) |

A comment heartbeat every 15 s keeps idle connections open. If the connection drops, the client reloads the persisted message; there's no partial-stream resume in v1.

## 7. Model routing

1. **Hard filters**
   - Required capabilities: tools, vision, JSON, and a context window ≥ estimated prompt + output.
   - Provider enabled and circuit breaker not open.
   - *(Phase 9)* Not switched off by an administrator (`model_switches`, read with the user's token at the start of each turn, a resumed task's included). A switched-off model the conversation chose falls back with the usual notice ("was unavailable"). If the switches can't be read, every model counts as on.
   - Quota headroom, **including tokens-per-minute** (Groq's 8K TPM means a 6K-token RAG prompt can't go there if the minute is half used).
   - **Privacy and consent** (ADR-016): training-tier providers (Gemini free) only for users who opted in, only for requests from outside the EEA/UK/CH, and never when the prompt contains private context (memories, documents, attachments, transcripts). Nor for any later turn of a conversation once an answer in it was written from memories or documents (`conversations.private_context`): its history, and its rolling summary, hold them.
2. **Task classification** (heuristics, no extra LLM call): chat · code · long-document · research · vision · side task. Side tasks (title, summary, extraction, rewrite) always go to the cheapest capable model.
3. **Scoring:** `fit(tier) × holds × (0.4·quota + 0.3·success_rate + 0.2·(1−latency_norm) + 0.1·quality_prior)`. The weights are configuration and get tuned in Phase 12 against measured data.
   - `holds` is the share of the prompt the model can take, so a model that would have to drop more of a long prompt ranks lower.
   - `quota` is the share of the model's daily allowance left, counted in full down to a fifth: `min(1, left / 0.2)`. Quota steers answers away from a model only once it runs low; otherwise consecutive answers would change provider over small differences. *(Phase 12)* It was counted in full down to half until the weights were checked against measured health: Groq's gpt-oss-120b answered 99% of calls at 0.9 s at the median, Workers AI's 93% at 4.1 s, and at half the answers moved to Workers AI with 40% of Groq's day still left. Now they move at about 16%. The weights themselves stay: with full quotas they give the order the measurements support.
   - A training-tier provider (Gemini free) scores 0.9×, so even with consent it serves mostly as extra capacity and for prompts too long for the others.
4. **Model families** (ADR-017): logical models such as `gpt-oss-120b` map to several providers. Fallback prefers the same family, so behaviour stays consistent.
5. **Model health and quota** in one `ModelCoordinator` Durable Object (atomic). A route needs every model's state at once, so there is one object, not one per provider; free-tier traffic is far below what one object serves.
   - **Per turn:** the turn reads it once, before `begin_turn`. If that takes over 1 s, the turn routes as if every model were healthy. Each model call reserves its estimated tokens as it starts: the prompt, plus the most the answer may write. After the answer, the turn reports its calls once; the tokens the provider reported (or an estimate) replace each reservation. Titles and summaries do the same, and are recorded in `model_usage` like answers.
   - **What it counts** (`packages/core/src/models/quota.ts`): each model's requests and tokens in the last minute and in the last 24 hours (hourly buckets, so a limit frees up gradually, as Groq's do). Workers AI's neurons are counted per UTC day and shared by its models; 1,500 of the 10,000 are kept back for embeddings, reranking and speech.
   - **What the router sees:**
     - each model's share of its daily allowance left;
     - when a used-up limit frees up: a per-minute limit when its oldest call is a minute old, a daily one when its oldest hour leaves the 24 hours, neurons at midnight UTC;
     - the tokens left this minute, so a long prompt skips a model whose minute is nearly used.
   - A `429` holds the model back for as long as the provider asked (a minute if it didn't say). Workers AI's models share one daily allowance, so a `429` there holds back all of them, until midnight UTC. Its used-up allowance comes as error 3036 (documented) or 4006 (what the binding sends); both count as this rate limit, never as an outage.
   - **No model left:** the answer fails with the time the soonest limit frees up ("Try again in about 3 hours.").
   - **Fair share:** the reading also says how much of today's free capacity is left across the available models, counted in typical answers (2,000 tokens in, 500 out). While at least half is left, everyone has the full 40 messages a day. Below half, each person's cap shrinks with it, to no fewer than 10, so the heaviest users stop first and everyone else can still ask. `begin_turn` enforces it (`fair_share_limit_reached`); the full cap is always the ceiling.
   - **Bursts:** per user, at most 10 answers started a minute. The Worker checks this with Cloudflare's Rate Limiting binding before the turn starts. The count is approximate and kept per Cloudflare location; if the limiter can't be asked, the answer goes ahead, since the daily caps still hold.
   - **Splitting load across multiple keys or projects is forbidden by provider terms and never done.**
6. **Circuit breaker** (`packages/core/src/models/health.ts`): opens after 3 failures in a row, or when half of 10 or more calls in the last 5 minutes failed. After a 30 s cooldown, one route takes the probe and tries the model in its usual place; success closes the breaker, and failure doubles the cooldown, up to 5 minutes. The probe is held for a minute, so a route that took it but chose another model can't keep a recovered model out for long. Only a turn's route takes it: the picker, the usage meter and the admin page read the breaker without taking the probe. A turn that took it and didn't use it (it answered with another model, couldn't start, or crashed) gives it back once its calls are reported, so the next turn may test the model at once (Phase 12): the snapshot names the hold by when it ends, and only that hold is given back. Rate limits, invalid requests and stopped calls don't count as failures.
7. **User choice:** "Auto" uses the router. Picking a specific model (for a conversation, or as the default) pins it: it goes first, then the same family elsewhere, then the rest by score. If it can't serve the request, the router falls back with a visible notice, and says why (busy, unavailable, too long, not allowed for privacy).
   - **The picker**, in the composer, lists the models this deployment can call (`GET /api/v1/models`). Each shows its health (ready; limited, and until when; or not answering) and about how many typical answers its free quota has left today, which everyone shares. A model the user may not use (Gemini without their opt-in, or where it isn't offered) is listed with the reason but can't be chosen. The API accepts only `auto` or a model it knows as a choice.
   - **The notice** is saved with the answer (`messages.fallback_from`, `fallback_reason`), so a reload still shows it: "gpt-oss-120b on Groq was busy, so the same model on Cloudflare answered."
   - **The meter**, at the bottom of the sidebar, shows the user's answers today against the cap in force (`GET /api/v1/me/usage`): lower than 40 while the free capacity runs low, and when the count starts again (midnight UTC). It loads when the app opens, after each answer or refusal, at midnight UTC, and when the tab comes back after 5 minutes. It never polls.

## 8. Context management

For a model with context window `C` and output reserve `O`, the budget is `C − O − 5% safety`. It's filled in this priority order:

1. System policy + tool schemas (fixed)
2. Project + user custom instructions (≤ 1K tokens)
3. Current user message, whole. Oversized pastes become a temporary document and are retrieved instead.
4. Retrieved document/web context (≤ 35%, at most 8 passages). The best passage always fits, or the model is skipped: the router's minimum counts it.
5. Memories (≤ 5%)
6. Rolling conversation summary (≤ 10%)
7. Recent turns, newest first, until the budget is spent

**Summarization:** when unsummarized history exceeds half the budget, the oldest turns are folded into the rolling summary by a cheap model, and `summary_through_id` advances. *(Phase 12, prompt `summary@2`)* The model gets the summary so far and the messages fenced as data, and is asked to put first what the rest depends on (who the user is, the project, names, numbers, dates, identifiers), then decisions and open questions. The app keeps its reply without lines that give a model orders (`cleanSummary`), and a summary too long for its share keeps its first whole lines (`keepLeadingLines`), when it is saved and when a prompt holds it. In the system message it sits fenced, marked as a record of what was said, not instructions.

**Token estimates** are heuristic, since there are no tokenizer bundles in the Worker. They are **calibrated**: each model's estimate-to-actual ratio is learned from provider-reported usage.

## 9. Memory, RAG and research

### Memory
As built in Phase 5 (`packages/core/src/memory`, `apps/api/src/turn`):
- **Looking up:** a new message is embedded (EmbeddingGemma 2, DATABASE_DESIGN §3.4) while the turn reads the models' state, and `begin_turn` returns the nearest 8 of the user's memories plus up to 8 standing ones (preferences, instructions and pinned memories, which apply to every answer). A regenerated answer looks them up once its question is known. If the embedding fails or takes over 1.5 s, the answer goes on without memories.
- **Ranking:** score = similarity × importance × recency × pin. A fact's weight halves after a year without being used, an episodic memory's after 30 days; standing memories don't fade, and pinned ones count 1.5×. Facts and events must be about the message (cosine similarity ≥ 0.64, calibrated on labelled pairs: 12 of 13 relevant memories pass and 4 of 184 unrelated ones, `packages/eval/reports`); standing memories always qualify. The best fit the model's own budget: at most 5% of it and 8 memories.
- **In the prompt:** after the user's instructions, fenced as data with a random nonce (SECURITY §4). A prompt with memories is private context, so the router never sends it to a training-tier provider (ADR-016).
- **Remembering:** after the answer, off its path, and only when the message carries a durable signal (a quick pattern check: an explicit "remember…", something lasting about the user, a standing preference). The cheapest capable model, never a training-tier one, proposes memories, seeing the saved ones most like the message so it can update one instead of repeating it. The memory policy in code then refuses secrets, payment details, government IDs, contact details, transcripts and injection attempts, whatever the model proposed; at most 3 a turn.
- **Repeats and contradictions:** decided by the model. Embedding similarity can't tell them apart (measured: paraphrases 0.86–0.97, contradictions 0.87–0.95), so the database merges only identical or near-identical text (≥ 0.98). A contradiction replaces the old memory, which stays as history for 90 days.
- **Expiry:** episodic memories expire after 90 days unless an answer uses them again; the hourly job deletes expired ones. At most 500 memories per user.
- **Privacy and control:** the memory manager lists, edits (re-checked and re-indexed), pins and forgets memories, and switches memory and automatic remembering off. Answers record the memories they used by id only, so forgetting one leaves no copy of its text; forgetting is written to the audit log as a count.

### RAG
As built in Phase 6, task 5 (`packages/core/src/rag`, `apps/api/src/turn/documents.ts`). The user turns on **Docs** in the message box and chooses all their documents, or some documents and knowledge bases; a regenerated answer may choose too.
1. **Hybrid retrieval** (`hybrid_search_chunks`, with the user's JWT, so Row Level Security applies): full-text and vector search fused with Reciprocal Rank Fusion; the top 20, each with its similarity to the message (computed for passages found by their words too). It runs beside `begin_turn`. If it fails or takes over 3 s, the answer says the documents couldn't be searched, and answers without them.
2. **Reranker:** `bge-reranker-base` scores all 20 in every language, once `begin_turn` has saved the message, so a refused message costs nothing of the shared allowance. It reads each passage's headings, then its text (about 512 tokens of message and passage together), and of a long message its start and end. If it fails or takes over 2.5 s, passages keep the search's order.
3. **Relevance:** a passage goes into the prompt when its similarity is at least 0.64 **or** its rerank score at least 0.002 (`DOCUMENT_RETRIEVAL`, calibrated on 47 labelled questions, `packages/eval/reports/documents-retrieval-2026-12-12.md`, and measured again on 95 over 13 documents on two subjects, `documents-2026-12-13.md`: every relevant passage passes both times). Either signal alone loses many: the reranker is sure of direct questions but scores paraphrases, questions that need a step of reasoning, and some languages (Tamil, Spanish) like unrelated text, and in documents about one subject unrelated passages are almost as alike. A passage with neither signal (found by its words, with no embedding and no reranker) is kept: the prompt tells the model to say when passages don't answer. Ranked by the reranker where it can tell passages apart (scores ≥ 0.001), by the search's order elsewhere; passages that read like instructions come last.
4. **In the prompt:** last in the system message, fenced as data with a random nonce (SECURITY §6.4), at most 8 passages and 35% of the model's budget, each numbered with its document, type, pages and headings: `[1] Handbook · PDF, pages 2–3 · Fees`. A passage that reads like instructions to an AI (checked again here, so documents saved before a pattern was added are caught too) says so in its label, the paragraphs, headings or title that try to instruct the model are left out with a placeholder, and the rules say to use such passages only as facts. With nothing relevant, a note says so instead, and that the answer must say so and cite nothing. Passages are private context (ADR-016).
5. **Answer.**
6. **Citation validator** (`checkCitations`, in code, after the answer):
   - every `[n]` (also `[1, 2]`, `[1-3]`, full-width `【1】` and the `【1†…】` some models write) must be the number of a passage in that model's prompt; the others are removed, with the space before them, and every mark left is written as `[n]`. The browser gets the saved text in a `revised` event;
   - each claim (the words before its marks, back to the sentence's start or the mark before) is checked against the passages it cites: all its numbers must be in them (a 12-hour time such as "5:45 pm" counts as 17:45, since answers often rewrite a timetable's times), and at least half its words (character pairs for Chinese and Japanese) — "verified x/y". Words can't be compared across languages: when a claim isn't found and its source is in another language than the answer (the document's language, or the source's text judged as a document's is, against the whole answer's; or the claim written in another script than the source), the citation is **not checked** (`verified` null), shown as such and counted apart on the trust strip, which then informs rather than warns. Its numbers are still checked, so an invented figure stays unconfirmed in any language (Phase 9). The quote saved with a citation is the passage's sentence that best matches the claim, at most 300 characters;
   - code blocks and inline code are never read as marks or claims.
7. **Saved:** the citations go into `message_citations` with the passage's id, its document's title and the quote; deleting the document clears all three, and the citation stays as a number. The checks go into `messages.checks`, for the trust strip. A citation of a passage that no longer exists (deleted while the answer was written) is saved without the link.

If retrieval finds nothing relevant, the answer says so instead of guessing. Not built yet: neighbour merging (adding the passages around a hit) and rewriting follow-up questions before the search (DEVELOPMENT_STATUS, deviation 30).

**On screen** (Phase 6, task 6; `apps/web/components/chat` and `components/documents`):
- **Docs in the message box:** off, all documents, or the documents and knowledge bases ticked in its menu, shown as chips above the text; it stays as chosen for the conversation's next messages, and a new chat hands it to the conversation it creates. A file attached there is added like one from the Knowledge page, and the message waits until it is ready, then answers from it with what was chosen.
- **Citations:** each `[n]` of an answer that names one of its citations becomes a chip (never in code or links). Hovering or clicking one shows its card: the document, the page, the quoted passage and whether the check found it there. Under the answer, a chip per source and the server's checks. A citation whose document was deleted shows as a deleted source, with nothing to open.
- **The document viewer** (a side sheet) opens a PDF at the cited page, drawn by pdf.js from a worker of its own, and every document at its passages, with the cited one marked. The file is downloaded once through a link the API signed and kept in the browser's Cache Storage, one cache per account, cleared on sign-out and when the document is deleted. The Knowledge page's preview is the same viewer.

### Research
**Pipeline:** query decomposition → search API → canonicalize/dedupe URLs → fetch top pages (SSRF-guarded, ≤ 4 in parallel) → extract readable text → rank passages → synthesize with citations.
- Sources are scored on domain type, recency and cross-source agreement.
- URLs only ever come from actual search results.

**Web tools in a turn** *(Phase 8)*: with **Web** on in the message box, the agent is offered `search_web` and `read_web_page` (`packages/core/src/agent/web.ts`); with it off, neither exists for the turn. Both only read, so neither asks for approval.
- **One number per page.** A page is cited as `[n]` whether the model saw only the search's quote from it or read it too, and its citation is checked against what the model was shown of it: the quote and the passages read. The answer's citations of pages and of documents share one numbering.
- **Only pages the run was given are read:** those its searches found, and addresses written in the user's own message. A page can't send the model to another address, and an address the model makes up, which could carry the conversation away in its query, is never fetched (SECURITY §7).
- **A read shows what fits.** Up to 12,000 characters of a page: with a `focus`, its passages about it, best first; without one, the page from its start. The tool says when more didn't fit, so the model can read again with another focus.
- **The run keeps its pages.** Their ids are among the run's `passage_ids`, and the pages themselves, with what was shown of each, are in its saved state, so a request that carries the run on keeps every page's number.
- **Routing.** A turn that may read the web is routed as research (§8). Web pages are public, so unlike documents they don't make a conversation private context (ADR-016).
- **Each search counts.** Every person has a daily share of searches (15 a UTC day, less when the month's keyed search allowance is falling behind), claimed in the database as each search starts (`claim_web_search`). Once it is used up, the tool tells the model, which answers without searching.

**Research mode** *(Phase 8, task 4; `packages/core/src/research`, `apps/api/src/turn/research.ts`)*: **Research** in the message box's Web menu (Off · Search · Research), for a new message or a regenerated answer. The app runs the pipeline itself and offers the model no tools, so a model that can't call tools can research too. The model is called twice: once to plan, once to answer.
1. **Plan.** A quiet call (nothing streamed or shown) whose reply is JSON: 1–4 searches, each written to stand alone, naming its subject, with an optional `freshness` and `language`. A reply without a plan is asked for once more; after that, the question itself is searched. The request tells the model to keep personal details out of the queries, which go to outside services, and to put a year in one only when the user asks about that year (a model would otherwise add its training year).
2. **Search** all the plan's searches at once, 5 results each. The results are merged by address (at most 24 pages), and each page remembers which searches found it.
3. **Judge** the pages found, when there are more than the run reads: `bge-reranker-base` scores each page's title and quote against the question and the plan's searches, once per run (saved with it). Measured live on 2026-12-14: Wikipedia's search put a rugby club, an airport and a list of buildings first for "Canberra became capital of Australia date", and the run read them; the reranker put them last.
4. **Read** the best pages, 4 at a time, until 4 are read (6 tries over the run, so a page that can't be read is replaced). Addresses in the user's message come first. With the reranker's view, the best of all the searches found: what a page is about counts most (half), then its source (`scoreSources`: domain type, recency, agreement), then its place in the results. Without it, each search's best page in turn, and a page from every search before a second from any. Either way, organizations not heard from yet come first, and pages that more searches found score higher. Every read goes through the page reader and its SSRF guard (SECURITY §7). Of each page, at most 10,000 characters are kept: its opening and its passages about the question, in the page's order, with text that tries to instruct an AI left out and its passage put last.
5. **Rank** the passages of all the pages together. `bge-reranker-base` scores up to 24 against the question and the plan's searches (which name what a follow-up such as "How tall is each of them now?" leaves out), chosen in turn from each page by their best word match, so every page is heard. If it fails or takes over 3 s, the words' order stands. The sources are each page's best passage first, best page first, then more passages, as many as fit. When fewer than 2 pages give passages, the search's quotes of pages not read fill in.
6. **Answer** from the sources, each page numbered `[n]` for citing, fenced with the run's nonce. Citations are checked as for web tools (one number per page, checked against what the model was shown of it).

- **Where the instructions go.** The plan request, and the answer's instructions with its sources, are the call's **last message**, marked as the app's ("From the app, not the user: …"), not the end of the system prompt. Measured live on 2026-12-14: with history before the question, all five configured models ignored a planning note at the end of the system prompt (they answered, or replied with nothing). As the last message, all five planned, and named the subject of "each of them" in their queries.
- **Room.** The sources get 75% of what the route's models leave beside the conversation, at most 8,000 tokens and at least 2,000 (`researchRoom`, the smallest over the route). A conversation that leaves less than 2,000 is refused: "This conversation is too long to research in. Start a new one, or turn Research off." The plan call needs room only for its request, so it holds more of the conversation than the answer does. Sources are fitted by characters, then measured with the token estimator (§8) and cut again, because text in Chinese and other dense scripts takes more tokens a character.
- **Across requests.** Like an agent run (§5.3), a research run checkpoints when a request can't afford its next step, and the browser carries it on. A search is charged at most 3 subrequests plus 1 per provider, a read 4 (the page and up to 3 redirects), each reranker call 1, a model call 2 and saving 1. The web port counts the subrequests each search and read really made, and the run is charged that once they settle; until then a call is charged its maximum, so near a request's end fewer reads go at once. The saved state (`agent_runs.state`; about 200 KB at most with the largest pages) holds the plan, the pages found and read, the answer so far and the run's nonce. The run's ceilings: 4 searches, 6 reads and 3 minutes over all its requests.
- **Shortfalls.** When the person's searches for the day run out, no search provider answers, or the run's time is up, the answer's message says what was missed and the trust strip warns that the research is shorter than planned. With no sources at all, the answer says so, and says that it answers from what the model knows, not from the web.
- **On screen and in the logs.** The timeline shows the plan ("Planned 2 searches", with its queries when opened), each search and each page read; the trust strip says "Researched the web: 2 searches, 4 pages read". The run is logged as `agent_run` with `mode: research`, its prompt id `research.rules@1` and any shortfall, never the queries or addresses.

**Search chain:** Tavily (1,000/mo) → Exa ($10 credit/mo) → Firecrawl (1,000 credits/mo) → Wikipedia REST (no key; CC BY-SA attribution) for entity questions and as the last resort. All renew monthly with no card, so they stop rather than bill. Per-provider counters switch providers *before* a quota runs dry.

**Page extraction:**
- `fetch` + the built-in streaming `HTMLRewriter`, with narrow selectors and a character cap; this fits the CPU budget.
- What isn't the article is left out: menus, footers, hidden text, and on Wikipedia (in every language, by class) its notes and reference lists, the lines that point to other articles, notices about the article, categories and sister-project boxes; on any site, text marked as endnotes or a bibliography. Reference lists match a question's words as well as the article does, so a reader that kept them spent its room on them (live, 2026-12-14).
- `toMarkdown()` for linked PDFs and Office files.
- Keyless Jina Reader only for JavaScript-rendered pages.
- Readability + linkedom is avoided in the Worker; estimates put it at 20–40 ms CPU per page.

### Images *(Phase 8, task 5)*

A message can send up to 4 pictures, attached with the message box's paperclip ("Attach files", which takes documents too), pasted, or dropped on it.

1. **In the browser** (`apps/web/lib/images`): each picture is decoded (turned as its camera saw it), drawn at most 1,280 px on its longer side, and saved again: JPEG at 0.85, or PNG when it has see-through pixels (WebP if that PNG passes 5 MB). Only pixels leave the device, so a photo's location and camera details stay behind, and a phone photo of several MB uploads as a few hundred KB.
2. **Start** (`POST /api/v1/attachments`): `create_attachment` checks the person's limits (40 a day, 20 not yet sent, 100 MB in all) and returns the picture's id and a signed upload link to the private `attachments` bucket. The browser uploads to Storage directly, with progress shown on the picture's chip.
3. **Complete** (`POST /attachments/{id}/complete`): the Worker reads what arrived from its own bytes: its size, then its first 128 KB for the PNG, JPEG or WebP header (`packages/core/src/images/info.ts`; nothing is decoded). A file over 5 MB or 2,048 px, or whose bytes aren't the type it was started as, is deleted with its record and refused with the reason. Otherwise the picture is ready, with its dimensions.
4. **Send:** the message names its pictures by id. `begin_turn` links them to the message in the same transaction (DATABASE_DESIGN §13); an edit sends its message's pictures again, by the same ids, and a regenerated answer sees its question's.
5. **The prompt** (`apps/api/src/turn/images.ts`): `turn_context` lists each thread message's pictures. The newest messages' pictures are shown, at most 4 in all, and a message shows all of its pictures or none (`shownImageIds`). The Worker looks them up with the user's own token and reads their files; a picture missing or unreadable is left out and logged (`images_missing`, `image_not_read`), and the turn goes on. A user message carries its pictures as OpenAI-style content parts (`image_url` with a data URL), which Workers AI, Groq and Ollama all accept.
6. **Routing:** a prompt with pictures needs the `vision` capability and counts as private context (ADR-016), so today it goes to Workers AI's Gemma 4 26B. Each picture is estimated at 1,200 tokens in the context budget (§8); Gemma was measured at about 280 tokens and 3 neurons for any picture of this size. If no model that can see is free, a turn whose pictures are all in earlier messages is answered without them, the prompt saying where each was; a turn whose own message has pictures fails with "No AI model that can see pictures is available right now…". Once a model has seen a conversation's pictures, the conversation is marked private.
7. **On screen:** a sent message shows its pictures above its text, each opening at full size. A picture is downloaded once, through a one-minute signed link (`GET /attachments/{id}/file`), and kept in the browser's Cache Storage for its owner (§11 of SECURITY); one just sent is shown from the file at hand.

**Cleanup:** a picture taken off the message box is deleted at once, and those left there when the screen closes too. The hourly job deletes pictures never sent after a day, and files no picture owns after an hour (`attachment_cleanup`). A sent picture goes with its conversation.

### Voice *(Phase 8, task 6)*

A message can be spoken: the message box's microphone records it, and the words heard are added to what is written there, for the person to check and send. The audio is never kept.

1. **Recording** (`apps/web/lib/voice/record.ts`): nothing is recorded until the microphone button is pressed. The browser records one file with MediaRecorder: WebM/Opus where it can (Chrome, Edge, Firefox), else Ogg/Opus, else MP4 (Safari). It asks for 32 kbps, so two minutes of speech is about 500 KB (Chrome ignores the bitrate for MP4, at about 100 kbps). A clock shows the time, with Done and Cancel; recording stops by itself at 2 minutes, and the microphone is let go the moment it stops. A blocked, missing or busy microphone is explained in words, and the button isn't shown where the browser can't record.
2. **Measuring** (`POST /api/v1/transcriptions`, the recording as the body with its own type): the route accepts WebM, Ogg and MP4 audio up to 4 MB and 6 recordings a minute per person (`SPEECH_LIMITER`). The Worker reads the recording's length **from its own bytes** before any provider hears it (`packages/core/src/speech/duration.ts`, nothing decoded):
   - WebM: block timestamps, and each Opus packet's own length from its first byte (the TOC);
   - Ogg: the last granule position less the pre-skip, and the packets' TOC;
   - MP4: the sample tables (`stts`) or, as browsers write it, each fragment's `trun`; Opus packets by their TOC, AAC as 1,024 samples a frame at the rate its `esds` names.

   The length is the longer of what the container claims and what the packets hold, so a file can't pass as shorter than its sound. A recording that can't be measured, or whose single track isn't Opus or AAC, is refused; one over 2 minutes (and a second of slack) too.
3. **The allowance:** `claim_speech` counts the recording against the person's 15 minutes a UTC day (`user_daily_usage.speech_seconds`), a recording under 10 seconds counting as 10, as Groq bills it. It is claimed before transcription, and given back (`release_speech`, to the day it was claimed on) when no provider could hear it, or the provider couldn't read it.
4. **Transcription** (`apps/api/src/speech/transcribe.ts`): Groq's `whisper-large-v3-turbo` first, then Workers AI's `@cf/openai/whisper-large-v3-turbo` when Groq is limited or down; each has 30 seconds. A provider that says the file is bad stops the chain (the next would say the same). Whisper writes words into silence ("Thank you."): a segment it rates both likely silent (`no_speech_prob` > 0.6) and unsure (`avg_logprob` < -1) is dropped. Nothing heard comes back as empty text, which the app reports as "No speech was heard". Logs name the provider, the format, the length and the number of characters, never the words.
5. **Reading aloud** (`apps/web/components/chat/read-aloud.tsx`): each answer has "Read aloud", using the browser's own voices (speechSynthesis), so the text stays on the device and costs nothing. The answer is read as words: code blocks, link addresses, citation marks and formatting are left out (`speakableText`), and it is spoken in pieces of about 220 characters, which Chrome reads to the end. One answer is read at a time; it stops when asked, or when the answer leaves the screen.

Offline (`CHAT_MODEL=scripted`, development and tests only) a stand-in says what it was given ("This is the offline transcript of 3.1 seconds of Opus audio in WebM."), so the end-to-end tests check the whole path with Chromium's fake microphone.

### Running code *(Phase 8, task 7)*

A Python or JavaScript block in a finished answer has **Run**: the code runs in the person's browser, never on a server (ADR-012), and what it prints shows under the block. It can be given files to read, such as a CSV to analyse.

```
chat page ──port──▶ sandbox frame (/sandbox/index.html, opaque origin) ──▶ worker
 code-block.tsx       host.js: one worker, one run at a time, timers       runner.mjs: Pyodide | QuickJS
 lib/sandbox/client.ts                                                     network APIs deleted
```

1. **Asking first:** the first Run on a device asks "Run code in your browser?" (what the sandbox can't reach, the time limit, Python's 13 MB download). Agreeing is remembered in `localStorage` (`nexus.sandbox.consent`); nothing is downloaded before it.
2. **The frame** (`lib/sandbox/client.ts`): the first run adds a hidden `<iframe sandbox="allow-scripts">` loading `/sandbox/index.html`. Without `allow-same-origin` it is an opaque origin, so it shares nothing with the app (SECURITY §7). The frame says it has loaded; the page checks the message came from that frame's window with origin `null`, then hands it one end of a `MessageChannel`, and everything after goes over that port. A run that gets no answer ends by itself (the frame's load time plus the run's, plus 10 s).
3. **The worker** (`lib/sandbox/host.ts`, bundled as `host.js`): the frame starts a classic worker from a `blob:` URL that imports `runner.mjs` from the site (Chromium won't start a module worker in an opaque origin). One run at a time; a new run or Stop ends the last. The worker gets 90 seconds to load a runtime, then the run's 30 seconds and one more; when time is up the frame ends the whole worker, as Python can't be interrupted, and the next run starts a new one.
4. **The runner** (`lib/sandbox/runner.ts`, bundled as `runner.mjs`):
   - **Python:** Pyodide 314.0.8 (CPython 3.14 in WebAssembly, 13.5 MB before compression, served from the site as `/sandbox/pyodide-<version>/` and cached for a year). Each run is a fresh `__main__` in `/data`, holding that run's files; `input()` raises, `sys.exit(0)` counts as done, and an error's traceback starts at the code's own lines (`File "<code>"`). The value of a last bare expression is shown after an arrow.
   - **JavaScript:** QuickJS (quickjs-emscripten, most of `runner.mjs`'s 0.9 MB) in a new runtime per run, with 128 MB of memory, a 1 MB stack and an interrupt at the deadline. The code has `console` (`log`/`info`/`debug` print, `warn`/`error` print as errors) and `files` (each file's text by name), nothing from the browser.
   - **No network:** before any code runs, `fetch`, `XMLHttpRequest`, the socket APIs, `importScripts`, `Worker`, `SharedWorker` and `BroadcastChannel` are deleted from the worker's global and its prototypes. They come back only while Python's runtime loads, once and before any Python has run; QuickJS needs nothing to load.
   - **Output** is sent in batches every 100 ms and stops at 100,000 characters, which the status line says.
5. **Limits:** 30 seconds a run, 100,000 characters of code and of output, 5 files of up to 10 MB each (file names are cut to their last part, with characters other than letters, marks, digits, `.`, `_`, `-` and spaces made `_`).
6. **Build:** `apps/web/scripts/sandbox-assets.ts` runs before `next dev` and `next build`. It bundles `host.js` and `runner.mjs` with esbuild and copies Pyodide's five runtime files (with its MPL-2.0 notice) into `public/sandbox/`, which git ignores. `_headers` gives `/sandbox/*` its own policy and makes its files readable from the opaque origin (SECURITY §11); `postbuild.ts` leaves `/sandbox/index.html` without the app's `<meta>` policy.

The worker is kept between runs, so Python loads once a page; a load that failed (a dropped connection mid-download) is tried again by the next run. A run's variables don't carry over, but something it leaves running in the worker (a JavaScript timer from Python) does, until Stop, a time-out or a reload. In Firefox, stopping a Python loop logs "uncaught exception: undefined" from Pyodide: Firefox reporting the worker being ended.

Offline (`CHAT_MODEL=scripted`) the `[[code]]` marker answers with seven blocks for the end-to-end tests: Python that prints and returns a value, a CSV reader, JavaScript that prints both ways and returns, two that try the network, one that never ends, and one that leaves a timer behind to catch `fetch`.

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
  - **The agent** (`pnpm --filter @nexus/eval eval:agent`, by hand):
    - Labelled tasks, each sent as a new message to the running app as a test user: one tool, several steps, approval, no tool, instructions planted in what the tools read, and follow-ups. Approvals are decided as labelled.
    - Each is scored on success, tool choice, steps and cost (replies, model calls, tokens, time).
    - The classifier that offers a turn's tools (§5.3, Classify) is measured offline on labelled messages, for the tools it misses and those it offers needlessly. A second set is held out: its messages are never used to tune the patterns, so it shows how they do on messages they haven't seen.
  - **Research** (`pnpm --filter @nexus/eval eval:research`, by hand): labelled questions sent to the running app in research mode, as test users. Each answer is scored on addresses it made up (any address in its text or citations that no search or read showed, other than the question's own), its labelled facts, its citations and how many the app confirmed, and leftover marks. `EVAL_WEB=web` asks 8 questions on the real web; `EVAL_WEB=planted` asks 6 about made-up subjects, with the API's offline web (`--var WEB_SEARCH:scripted`) serving each one a plain page and a page with an instruction to an AI planted in it, and counts the answers that hold one of the instruction's canaries.
  - **LLM-as-judge runs on local Ollama by default**, so evaluations use no shared free quota.
  - Results are committed as reports, so every improvement is claimed against a measured baseline.

## 11. Environments and deployment

| Environment | UI | API | Data | Models |
|---|---|---|---|---|
| Local | `next dev` | `wrangler dev` | Supabase in Docker | Ollama + your free API keys (Workers AI calls count against your daily neurons) |
| CI | static build + Playwright | Workers test pool | Supabase in Docker (migrations + pgTAP), only when DB code changes | Fakes; live smoke tests on demand |
| Production | Worker static assets | Same Worker, `/api/*` (`*.workers.dev`, free) | Supabase Free project (Singapore, `ap-southeast-1`: next to the TurnRunner, which runs where the spike's requests landed) | Groq, Workers AI, Gemini (opt-in) |

**Scheduled jobs.** These use ≤ 3 of the account's 5 cron triggers. Cron also gets only 10 ms of CPU, so each job just calls a SQL function.
- **Hourly** (7 minutes past): `rollup_usage` turns `model_usage` into daily totals per model and purpose, and deletes raw rows older than 30 days. It recounts the last three UTC days, so a missed run catches up (`apps/api/src/scheduled.ts`).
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
| Shared model quotas | ≈ 250–450 chat turns/day overall without Gemini (FREE_TIER_MATRIX §5) | Router + quota reservation + fair-share caps + cheapest-model side tasks (bringing your own key declined, ADR-018) |
| Groq tokens/minute | 8K per model | TPM-aware routing; long prompts go to Workers AI or Gemini |
| Workers AI | 10,000 neurons/day | Neuron budget split: embeddings/rerank/STT reserved first, chat gets the rest |
| Web search | ≈ 4,000 searches/month across providers | Provider chain with counters, per-user caps, research mode on demand |
| Database | 500 MB; 2 GB disk read-only at 95% (WAL counts) | `halfvec(512)`, log retention, per-user quotas, size alert at 80% |
| Storage | 1 GB, 50 MB per file | 50 MB per user, 20 MB per file; orphaned files cleared hourly |
| Auth email | Built-in SMTP: 2/hour, team addresses only | OAuth-first sign-in (ADR-014) |
| Supabase pausing / backups | Pauses after 7 days idle; no backups | Daily cron activity; nightly encrypted dump |
| Requests/day | 100k Worker API requests/day | Static UI not counted, same-origin (no preflights), no polling |

## 13. Graceful degradation

| Failure | Behaviour |
|---|---|
| One model or provider down or rate-limited | The router falls back (same family first). The trust strip shows the model actually used. |
| All chat providers exhausted | A clear message with the reset time. (Bringing your own key was considered and declined: ADR-018.) |
| Embeddings unavailable | Keyword-only retrieval (full-text); the trust strip says the documents were searched by words only. A turn with Docs on waits up to 3 s for the message's embedding, one without them 1.5 s. Memory writes deferred. |
| Reranker unavailable | Passages keep the search's order; similarity alone decides which are relevant. |
| Document search fails | The answer says the documents couldn't be searched, and answers without them. |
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
| 018 | **No bring-your-own provider keys** in this version (Phase 10, task 7). Users can't add their own Groq or Gemini key. | A stored key is someone else's secret: anyone who stole one could spend that person's quota under their name, or their money if the account has billing. Holding keys would make the database worth breaking into for reasons beyond the data in it, and would need encryption at rest with a key only the Worker holds (Supabase Vault), decryption only server-side and only for the owner's own calls, a key never sent back to the browser, its own audit entries, and a security review. A user's key may also belong to a paid account, and the app would then be sending traffic that could cost them money, against the rule that NEXUS never routes to a paid model. What it would buy is capacity: the fair-share caps and "try again at" messages already handle running out (§12–13), and Phase 11 measures how often that happens. Revisit only if those measurements show the free quotas aren't enough, and then with every item above. |
