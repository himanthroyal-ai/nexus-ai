# NEXUS AI — Free-Tier Matrix

> **Last verified: 2026-12-11; AI providers (§2) re-checked 2026-12-12.** Official documentation and pricing pages were fetched on those dates; source URLs are recorded for audit.
> **Labels:** **V** = confirmed on an official page · **M** = measured by us on a real Free account (§6) · **U** = unconfirmed, a community report, or our own arithmetic · **C** = official pages contradict each other (we test it ourselves).
> **Re-verify:** before every deployment and monthly. This file is the single record of limits; the router and quota configuration are derived from it.

## 0. The rule that guarantees $0

**Never add a payment method to any account.** Every service below either has no paid path without a card or explicitly blocks (rather than bills) on the free plan. Adding a card is what turns several of them (Upstash, R2, Google billing) into pay-as-you-go.

## 1. Summary

| Service | Role in NEXUS | Free allowance | Card? | When exhausted |
|---|---|---|---|---|
| **GroqCloud** | Fast chat, tools, speech-to-text | e.g. gpt-oss-120b: 30 RPM · **100 RPD** (M; its docs say 1K) · **8K TPM** · 200K TPD (V) | No (V) | HTTP 429 (V) |
| **Cloudflare Workers AI** | Chat, vision, **embeddings**, rerank, STT, doc conversion | **10,000 neurons/day**, all models (V) | No | Errors; no billing possible on Free (V) |
| **Google Gemini API** | Opt-in extra chat capacity, 1M context | Per-model limits **unpublished**, "not guaranteed" (V) | No | HTTP 429; no auto-billing (V) |
| **Ollama** | Local dev, evaluation judge | Your hardware | — | — |
| **Tavily → Exa → Firecrawl → Wikipedia** | Web search chain | ≈ 4,000 searches/month combined (V/U) | No | Requests rejected |
| **Cloudflare Workers** | API + static UI + cron | 100k API requests/day; **static asset requests unlimited** (V) | No (V) | Error 1027/1102; no billing (V) |
| **Durable Objects (SQLite)** | Chat turns, model quota and circuit breakers | 100k requests/day · 13,000 GB-s/day · 5 GB (V) | No | Errors until 00:00 UTC (V) |
| **Supabase** | Postgres + pgvector, Auth, Storage | 500 MB DB · 1 GB storage · 5 GB egress/mo · 50k MAU (V) | Not required (V: Free plan never charged) | Notified, then restricted (402/read-only) (V) |
| **GitHub + Actions** | Repo, CI/CD | Public repos free; private: $12/mo compute credit (V) | No | Blocked, not billed (V) |
| ~~Vercel Hobby~~ | *Not used in production* (§4.4) | — | — | — |
| ~~Upstash Redis~~ | *Not used* (§4.5) | — | — | — |

## 2. AI inference

### 2.1 Google Gemini (AI Studio key)

**Free models (V):**
- `gemini-4-hydrogen` (stable, Nov 2026)
- `gemini-3.8-flash`, `gemini-3.6-flash`
- `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-2.5-flash-lite`
- `gemini-3-flash-preview` (preview)
- Gemma 4 open models: `gemma-4-31b-it`, `gemma-4-26b-a4b-it`

Google recommends **Gemini 4 Hydrogen** and **3.5 Flash-Lite** for new projects, and calls 3.8 Flash its previous-generation Flash model. Those two are the Gemini models in our registry. `gemini-2.5-flash-lite` stays available only to existing users. (V, 2026-12-12)

**Context:** 1,048,576 tokens with up to 65,536 output. Hydrogen can decode up to 1,048,576 tokens with "long decode", and its thinking levels are low, medium, high and xhigh. (V)

**Capabilities:** function calling, structured output, thinking, streaming; text, image, video, audio and PDF input. (V)

**Not free:** `gemini-4-carbon/neon/argon`, `gemini-3.1-pro-preview`, and all image and omni generation. `gemini-4-argon` is deprecated and routes to Carbon after 2026-12-15. (V)

**Limits:**
- Google no longer publishes per-model free limits for text models; your project's limits appear only in AI Studio. The rate-limits page gives free numbers only for special models (Transcribe, Live, Decision). Re-checked 2026-12-12. (V)
- The documentation moved from ai.google.dev to aistudio.google.com/docs. (V)
- A forum report gives 15 RPM / 250K TPM / 500 RPD for `gemini-3.1-flash-lite`. (U)
- Limits apply **per project** and reset at **midnight Pacific (13:30 IST)**. (V)
- Deprecated IDs silently reroute, e.g. `gemini-2.5-flash` → `gemini-3.5-flash-lite`. Pin IDs and validate them. (V)

**Features we don't use:**
- **Embeddings** (`gemini-embedding-2`, `gemini-embedding-001`): free, but inputs may be used for training (see below).
- **Grounding with Google Search:** free only on `gemini-2.5-flash-lite` (500 RPD). The terms forbid modifying, mixing, caching or analysing grounded output, which conflicts with our citation pipeline. (V)

**Terms that shape our design (V):**
1. Free-tier content **may be used to improve Google products and read by human reviewers**. The terms say *"Do not submit sensitive, confidential, or personal information."*
2. Users in the **EEA, Switzerland and the UK may only be served through paid services.**
3. Users must be **18+**, and the app must not target minors.
4. **No circumventing limits**: rotating keys or projects is forbidden.
5. Linking billing permanently removes the project's free quota.

**→ NEXUS policy:**
- Gemini is **opt-in per user**.
- It is blocked for EEA/UK/CH requests, detected from `request.cf.country`.
- The app requires 18+ at signup.
- **Private context is never sent to Gemini**: memories, documents, attachments and transcribed audio.

### 2.2 GroqCloud (free plan; limits per organization)

| Model | RPM | RPD | TPM | TPD | Notes (V) |
|---|---|---|---|---|---|
| `openai/gpt-oss-120b` | 30 | **100** (M) | 8K | 200K | Tools (not parallel), JSON; 131K ctx / 65K out |
| `openai/gpt-oss-20b` | 30 | **100** (M) | 8K | 200K | same |
| `qwen/qwen3.8-27b` *(preview)* | 30 | 1K | 8K | 200K | Parallel tool calls; 16K out |
| `openai/gpt-oss-safeguard-20b` | 3 | 1K | 2K | 200K | Safety/policy classifier |
| `whisper-large-v3(-turbo)` | 20 | 2K | 7.2K audio-s/h | 28.8K audio-s/day | 25 MB file cap. **Voice uses `-turbo`**; a recording under 10 s is billed as 10 s. Heard Chrome's WebM/Opus, MP4/Opus and MP4/AAC recordings word for word (M, 2026-12-15) |
| `canopylabs/orpheus-v1-english` *(TTS, preview)* | 10 | 100 | 1.2K | 3.6K | — |

- **Not free any more:** Llama models are Enterprise-only now. Groq has no embedding models. (V)
- **Previews aren't used:** Groq may withdraw them at short notice. New previews since 2026-12-11: `minimaxai/minimax-m2.7`, `meta-models/muse-spark-open`. (V, 2026-12-12)
- **Data:** Groq is "not permitted to use Inputs or Outputs for training". Logs are kept up to 30 days, and zero-data-retention can be switched on. (V)
- **API:** OpenAI-compatible at `https://api.groq.com/openai/v1`. It rejects `logprobs`, `logit_bias` and `messages[].name`, and requires `n = 1`. (V)
- **100 requests a day, not 1,000** (M, 2026-12-15). Groq's rate-limit page still lists 1K RPD for both gpt-oss models, and says an organization's own limits are on its console's limits page. This organization's response headers say `x-ratelimit-limit-requests: 100` for each (the day's count resets on a rolling window: 17 and 40 were left, resetting in 20 h and 14 h, after the research evaluations). The registry plans with 100, so the router moves to Workers AI before Groq refuses. A research answer is 2 requests, an agent turn 1 per step: about 50 research answers, or 100 plain turns, a model a day.
- **The 8K TPM is the binding limit.** A RAG turn with ~6K tokens of context uses most of one minute's budget, and 200K TPD is about **80 turns/day per model** (U). So the router sends short turns to Groq and long-context turns elsewhere.

### 2.3 Cloudflare Workers AI

**Free allowance:** 10,000 neurons/day, reset at 00:00 UTC (05:30 IST). (V)

**Rate limits:** text generation 300 RPM, embeddings 3,000 RPM. Calls made from `wrangler dev` count too. (V)

**Paid-only models** (Kimi, GLM-5.x, DeepSeek-V4, …) can't be used on Free. (V)

| Chat model | Neurons/M in / out (V) | Context | Tools | ≈ turns/day if the whole budget went to it (U)* |
|---|---|---|---|---|
| `@cf/openai/gpt-oss-120b` | 31,818 / 68,182 | 128K | ✓ | ~100 |
| `@cf/openai/gpt-oss-20b` | 18,182 / 27,273 | 128K | ✓ | ~200 |
| `@cf/google/gemma-4-26b-a4b-it` | 9,091 / 27,273 | 256K | ✓ + vision: a picture counts as about 280 input tokens, ≈ 3 neurons, whatever its size up to 1,280 px (M, 2026-12-15) | ~314 |
| `@cf/zai-org/glm-4.7-flash` | 5,500 / 36,400 | 131K | ✓ | ~342 |
| `@cf/ibm-granite/granite-4.0-h-micro` | 1,542 / 10,158 | 131K | ✓ | ~1,200 |
| `@cf/meta/llama-4-scout-17b-16e-instruct` | 24,545 / 77,273 | 131K | ✓ | ~114 |
| `@cf/mistralai/mistral-small-3.1-24b-instruct` | 31,876 / 50,488 | 128K | ✓ | ~112 |
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | 26,668 / 204,805 | **24K** | ✓ | ~64 |

\* Assumes 2K input + 500 output tokens per turn; reasoning tokens bill as output.

| Other models and features | Cost (V) | Our use |
|---|---|---|
| `@cf/google/embeddinggemma-2` | **154 neurons/M tokens** (≈ 65M tokens/day) | **Standard embedding model**: 512 dims via `dimensions`/Matryoshka; multilingual; 8,192-token input |
| `@cf/baai/bge-m3` | 1,075 neurons/M | Fallback embedding model (1024 dims; switching needs a full re-embed) |
| `@cf/baai/bge-reranker-base` | 283 neurons/M; each passage is billed with the question, as long as the call's longest, up to 512 tokens (M) | Reranker for answers from documents: **at most ≈ 3 neurons a turn** (20 passages × 512 tokens), and for research at most ≈ 5 a run (24 passages, and 24 found pages' titles and quotes). Measured: 95 neurons for 47 questions × 14 passages, and 501 tokens for a live turn with 3 short passages (M, 2026-12-12). Its card says English and Chinese; we use it for every language, because the similarity floor catches what it misses: it was sure of Chinese and Hindi questions but blind to a Tamil and a Spanish one (ARCHITECTURE §9) |
| `@cf/openai/whisper-large-v3-turbo` | 46.63 neurons/audio-min (≈ 214 min/day) | Speech-to-text fallback, when Groq is limited or down. Takes the recording as base64; heard Chrome's WebM/Opus, MP4/Opus and MP4/AAC word for word, in 1–5 s for 5 s of speech (M, 2026-12-15) |
| `@cf/myshell-ai/melotts` | 18.63 neurons/audio-min | Optional server TTS (browser speech is the default) |
| `env.AI.toMarkdown()` | Free except image inputs | Server-side document conversion fallback (PDF, DOCX, XLSX, ODT, CSV…; not PPTX/DOC) |

- **Data:** Cloudflare does not train on inference inputs and does not retain them. (V)
- **Model churn:** `embeddinggemma-300m`, `qwen3-30b-a3b-fp8` and `nemotron-3-120b-a12b` were deprecated on 2026-11-20. (V) A daily cron validates our registry IDs.
  - On 2026-12-12 the pricing page still listed `qwen3-30b-a3b-fp8` and `nemotron-3-120b-a12b`; we don't use them.
  - New: `@cf/qwen/qwen3.8-27b` at 40,909 / 290,909 neurons/M. We don't use it: its output costs about four times gpt-oss-120b's.
- **Answer length:** the gpt-oss models' `max_tokens` defaults to **256**, and Gemma 4 takes `max_completion_tokens` instead. Every request must set its own limit. (V, model pages)
- **AI Gateway** (free): caching of identical requests, rate limits, analytics. (V) Not used in v1: our router covers it, and gateway logs would store prompts.

### 2.4 Ollama (local only)

- **API:** OpenAI-compatible at `http://localhost:11434/v1/`, with streaming, tools, JSON, images and embeddings. (V)
- **Fits your RTX 5050 (8 GB VRAM) / 24 GB RAM:**
  - Chat: **`qwen3.5:4b`**, the registry's choice: 3.3–4.0 GB, with vision, tools and thinking (updated November 2026). Alternatives are `qwen3:8b` (5.2 GB, a year old, no vision) and `gemma4:e4b` (6.6–9.5 GB, vision). (V for sizes, 2026-12-12)
  - Embeddings: `embeddinggemma-2` (small variant) or `bge-m3`.
- **Context length:** with under 24 GiB of VRAM, Ollama serves 4K tokens per request whatever the model supports (32K with 24–48 GiB, 256K above). The slider in Ollama's settings or `OLLAMA_CONTEXT_LENGTH` raises it, at the cost of more memory. (V)
- **Uses:** development, offline testing, and the **LLM-as-judge for evaluations**, which costs zero shared quota.
- **Limitation:** a deployed Worker can't reach localhost.

### 2.5 Evaluated and rejected

| Option | Reason (V) |
|---|---|
| OpenRouter `:free` | Only 50 requests/day without a purchase, and some providers train on prompts. Possible later as a consent-gated extra. |
| Hugging Face Inference Providers | Free users get no monthly credits. |
| Mistral API | The free mode includes no API usage. |
| Cerebras | Requires a payment method, and credit expires in 30 days. |
| GitHub Models | Retired on 2026-07-30. |
| Gemini embeddings and Search grounding | Training/review terms for private data; grounding's display and caching rules. |

## 3. Web search & extraction

| Service | Free allowance (V) | Card | Renews | Notes |
|---|---|---|---|---|
| **Tavily** (primary) | 1,000 credits/mo (basic search = 1 credit) | No | Monthly | 100 RPM; snippets built for LLMs |
| **Exa** (fallback 1) | $10 credit/mo ≈ 2,500 Lite searches | No | Monthly | 10 QPS |
| **Firecrawl** (fallback 2) | 1,000 credits/mo; search = 2 credits per 10 results | No | Monthly | 10/min, 2 concurrent |
| **Wikipedia REST** (last resort) | No key; 200 req/min with a proper User-Agent | No | — | CC BY-SA 4.0: link to the source |
| `HTMLRewriter` (built into Workers) | ~2 ms CPU median for HTML→text (U, third-party test) | — | — | Primary page extractor |
| Jina Reader (no key) | 20 RPM per IP | No | — | JS-rendered pages only; Worker egress IPs are shared (U) |
| Browser Run | 10 browser-min/day; `/markdown` 1 req/10 s | No | Daily | Last resort |

**Rejected:**
- **Brave:** needs a card.
- **Google Custom Search JSON API:** closed to new customers; ends 2027-01-01.
- **Bing Web Search API:** retired 2025-08-11.
- **Jina Search:** one-time token grant.
- **Serper:** one-time trial.
- **SearXNG:** no free always-on host.
- **Cohere Rerank:** trial keys aren't allowed in production.

## 4. Platform services

### 4.1 Cloudflare Workers (Free)

| Limit | Value |
|---|---|
| Requests | **100,000/day** per account, reset at 00:00 UTC. **Static-asset requests are free, unlimited and not counted.** (V) |
| CPU | **10 ms per request** and per cron run. **I/O wait doesn't count.** Occasional overruns are tolerated; repeated ones are terminated (Error 1102). Cloudflare notes that auth, SSR or large payload parsing "typically use 10–20 ms". (V) **Measured (M):** enforcement comes and goes. A streamed response that gets terminated is simply cut off: the client has already received HTTP 200 and sees a truncated body, not an error page (§6). |
| Memory | 128 MB per isolate (V) |
| Subrequests | **50 external** (fetch, including redirect hops) **+ 1,000 to Cloudflare services** (bindings), counted separately. Max 32 Worker invocations via service bindings. (V) |
| Concurrency | 6 connections waiting for headers at once; the 7th queues (V) |
| Script size | 64 MiB uncompressed. The compressed cap was removed on 2026-09-04. Startup must finish within 1 s. (V) |
| Streaming wall-clock | No limit while the client stays connected. Work may be cancelled on client disconnect. (V) |
| `waitUntil` | ≤ 30 s after the response or disconnect, shared by all calls in the request (V) |
| Cron triggers | **5 per account** (10 ms CPU, 15 min wall) (V) |
| Env vars | 64 per Worker, 5 KB each (V) |
| Static assets | 20,000 files per version, 25 MiB per file; `_headers` 100 rules (V) |
| Workers Logs | 0.5 GB/day ingestion, 7-day retention; ingestion stops at the cap (V) |

### 4.2 Other Cloudflare products on Free

| Product | Allowance | Our use |
|---|---|---|
| **Durable Objects (SQLite)** | 100k req/day · 13,000 GB-s/day · 5M rows read and 100k written per day · 5 GB (V). Per-request CPU: **large**: one request used 9.3 s and completed (M), consistent with the documented 30 s; the 10 ms figure doesn't apply. Per-object storage: **C** (10 GB vs 1 GB). | **Yes**: chat-turn runner (ADR-015), and one model coordinator for every model's circuit breaker and free quota. |
| Rate Limiting binding | GA; 10/60 s windows; per-location and eventually consistent (V). **Works on Free** (M) | **Yes**: per-user burst limit, 10 answers started a minute |
| KV | 100k reads, **1k writes**/day (V) | Read-mostly config cache only |
| D1 | 5M rows read, 100k written per day; 500 MB per DB (V) | Not needed (Supabase is the database) |
| Queues | 10k ops/day; 24 h retention; consumers get 10 ms CPU (V); behaviour when exhausted U | Not in v1 |
| Workflows | 3,000 steps/day; 10 ms CPU per step (V) | Not in v1. The step cap is too tight for agent runs. |
| Hyperdrive | 100k queries/day (V). Supabase direct host is IPv6-only on Free (V); Hyperdrive IPv6 support U | Not in v1. We use PostgREST RPCs. |
| Browser Run | See §3 | Last-resort rendering |
| **R2** | 10 GB free, but **overage bills with no cap** and requires a checkout flow (V) | **Never used** (billing trap). Files go to Supabase Storage. |

### 4.3 Supabase (Free)

| Limit | Value (V) |
|---|---|
| Projects | 2 active (paused ones don't count) |
| Database | **500 MB** quota. Disk is fixed at 2 GB and goes **read-only at 95%, with WAL counted**. |
| Compute | Nano: shared CPU, ≤ 0.5 GB RAM. 60 direct connections; 200 pooler clients (pool size 15). |
| Storage | 1 GB total, **50 MB max upload** |
| Egress | 5 GB + 5 GB cached per month (API responses count) |
| Auth | 50,000 MAU. **Built-in SMTP: 2 emails/hour, only to project team addresses.** Sign-in/up: 30 per 5 min per IP. |
| Pausing | After 7 days of low activity, with a warning email first. Restore from the dashboard; restorable for 1 year. |
| Backups | **None on Free.** `supabase db dump` is recommended. |
| pgvector | HNSW/IVFFlat; HNSW up to 2,000 dims (`vector`) or 4,000 (`halfvec`). 0.8.x iterative scans are documented; check the version with `select extversion from pg_extension where extname='vector'`. |
| Edge Functions | 500k invocations/mo · 2 s CPU · 150 s wall · 256 MB (fallback runtime for CPU-heavy work) |
| Realtime | 200 peak connections, 2M messages/mo (not used in v1) |

- **API keys:** `sb_publishable_…` is safe to put in the browser. `sb_secret_…` bypasses RLS and is rejected from browsers. Legacy `anon`/`service_role` keys are deprecated in early 2027, **so we use the new keys from day one**. (V)
- **JWT verification:** new projects sign tokens with **ES256** (asymmetric). The Worker verifies them with `jose` against `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (edge-cached for 10 min), checking issuer `https://<ref>.supabase.co/auth/v1` and audience `authenticated`. The JWKS fetcher lives at module scope, because each refetch costs one subrequest. (V)

### 4.4 Vercel Hobby: why it isn't the production host

- **Terms of Service §4 (updated 2026-10-19):** *"You shall only use the Services under a Hobby plan for your personal or non-commercial use."* Vercel may disable projects without notice. (V)
- **Limits:** going over Hobby limits **pauses the team for 30 days**. Functions cap at 300 s including streams, and memory is billed for the whole stream. (V)
- **Decision:** serve the static Next.js build from Cloudflare's free, unlimited static assets, on the same origin as the API. The build stays Vercel-compatible, so Vercel can be added later for PR preview links while the project is non-commercial.

### 4.5 Upstash Redis: why it isn't used

- **Allowance:** 500K commands/month (about 16K/day). Each command is an HTTP call that counts against the Worker's 50 external subrequests. (V/U)
- **Idle deletion:** free databases with no traffic are **deleted after about 30 days**. (V)
- **Billing trap:** **adding a card automatically switches the account to pay-as-you-go.** (V)
- **Replacement:** Durable Objects do the same job with stronger consistency, a larger free allowance, no external subrequests and no billing path.

### 4.6 GitHub Actions

- **Public repos:** standard runners are free. (V)
- **Private repos:**
  - A **$12/month compute credit**, about 2,000 Linux minutes. Windows and macOS minutes use it faster. (V)
  - Storage: 500 MB of artifacts, 10 GB of cache. (V)
  - With no card on file, usage is **blocked, not billed**, once the credit is used. (V)
- **CI design:** Linux runners only. Jobs that need the database run only when migrations or DB code change.

## 5. Capacity planning: how many users can this serve for free?

Every provider's free quota is **shared by all users** (per project, organization or account), and splitting usage across accounts is prohibited. These are estimates (U).

| Resource | Daily ceiling | Bottleneck? |
|---|---|---|
| Groq chat (2 gpt-oss models × ~80 turns; previews aren't used) | ~160 turns | **Yes**, with Workers AI |
| Workers AI chat (≈ 8,500 neurons after embeddings, rerank and STT) | ~85–270 turns: the model picker counted 86 for gpt-oss-120b, 169 for gpt-oss-20b and 267 for Gemma 4 26B, each as if it had the whole allowance (M, 2026-12-12) | **Yes** |
| Gemini (opted-in users outside EEA/UK/CH) | Unknown; maybe hundreds per model | Bonus capacity |
| Web search | ~130/day (≈ 4,000/month) | For Search and Research in the Web menu, 15 a person a day |
| Worker API requests | 100,000 | No (≈ 3–5 per chat turn, including the usage meter's refresh) |
| Durable Object requests | 100,000 | No (≈ 5–7 per chat turn: the turn runner; the model coordinator's read, one reservation per model call and one report; and the usage meter's read) |
| Durable Object duration | 13,000 GB-s | No: an object is billed at 128 MB while active, so a 10-second streamed turn ≈ 1.25 GB-s, or ≈ 10,000 such turns a day (U, arithmetic) |
| Supabase egress | ≈ 165 MB/day (5 GB/month) | No at this scale (≈ 50–100 KB per turn; a turn with Docs on adds up to ≈ 65 KB, the 20 passages its search returns (U, arithmetic)). Opening a document's file counts too, so the viewer keeps opened files in the browser |
| Document indexing (Workers AI embeddings) | At most ≈ 370 neurons per person a day (3,000 passages of up to 800 tokens); a 20-page document is about 40 passages, ≈ 3 neurons | No, though a heavy indexing day takes from chat's share |
| Answers from documents (Workers AI rerank) | At most ≈ 3 neurons a turn with Docs on, so 100 such turns ≈ 290 neurons (M, 2026-12-12) | No, though it takes from chat's share |
| Research answers | Two model calls each (the plan, then the answer), so about two chat turns; 1–4 searches, 2 in most plans (M, 2026-12-14); the reranker at most ≈ 5 neurons (24 passages × 512 tokens, then 24 found pages' titles and quotes, ≈ 170 tokens each) | Through chat and search: about 7 research answers use up a person's 15 searches |
| Supabase Storage | 1 GB in all, not per day | Not soon: 50 MB of documents and 100 MB of pictures per person. The browser shrinks pictures to 1,280 px first, so a phone photo is usually 100–400 KB, and pictures never sent are deleted after a day |
| Pictures in answers (Workers AI, Gemma 4) | About 3 neurons a picture, beside the turn's own tokens; at most 4 in a prompt (M, 2026-12-15). Supabase egress: each picture is downloaded once per browser, then kept there | No, though a turn with pictures can only go to Gemma 4 |
| Speech-to-text (Groq Whisper, then Workers AI) | Groq: 2 hours of audio an hour and 8 a day for everyone (20 recordings a minute). Each person: 15 minutes a day, 6 recordings a minute, a recording counting at least 10 s | No: 8 hours a day is 32 people's whole allowance. If Groq runs out, Workers AI costs ≈ 47 neurons a minute, so its fallback takes from chat's share |
| Reading answers aloud | The browser's own voices: no provider, no quota | No |
| Running code | In the person's browser: Pyodide and QuickJS are static files from the Worker's assets (271 files in the build, the largest Pyodide's 9.6 MB WebAssembly, under the 25 MiB a file), and static-asset requests are free and not counted. Python's first run downloads 13.5 MB (less compressed), then the browser keeps it a year (M, 2026-12-15) | No: no server, provider or quota is involved |
| **Chat turns overall (without Gemini)** | **≈ 250–450/day** | |

**What that means:** at about 15 messages per active user per day, NEXUS AI serves **roughly 15–30 daily active users** on shared free quota, and more with Gemini opt-ins. That fits a portfolio project, a team or a small community. It isn't enough for a public launch, and we never claim otherwise.

**Ways to grow without paying:**
1. **Bring your own key (optional):** users add their *own* free Groq or Gemini key and use their own quota under their own account and terms. *Considered and declined in Phase 10 (ARCHITECTURE ADR-018): holding other people's keys makes a stolen database worth more, and a key may be on a paid account.*
2. **Cheapest-capable models for side tasks** (titles, summaries, memory extraction): `granite-4.0-h-micro` or `gpt-oss-20b`.
3. **Fewer model calls:** selective memory extraction, token-budgeted context, and caching repeated work.

**Default fair-share caps** (admin-configurable): 40 messages, 15 web searches, 40 pictures, 15 minutes of speech and 3,000 indexed document passages per user per day, with 25 documents and 50 MB of files per user, and 100 MB of pictures. Per minute: 10 answers, 6 recordings, 3 data downloads or deletions and 10 new memory texts. One person keeps at most 5,000 conversations, 500 memories, 50 projects and 50 knowledge bases. Caps shrink automatically when remaining global quota is low.

## 6. Open questions resolved by measurement (Phase 1 spike / later phases)

| Question | Why it matters | When |
|---|---|---|
| Durable Object CPU limit on Free (C) | Decides whether heavy turn logic can live in a DO | ✅ Answered by the Phase 1 spike (below) |
| Real CPU of a streamed 1K/4K-token turn in a Free Worker | Confirms the 10 ms budget, or triggers the fallback runtime (ADR-015) | ✅ Answered by the Phase 1 spike (below) |
| Rate Limiting binding available on Free (U) | Per-IP burst limits | ✅ Answered by the Phase 1 spike (below) |
| Gemini per-project limits | Router configuration | When you create the key (read from AI Studio) |
| Free custom SMTP for auth emails (U) | Email/password sign-up and reset | Moved to Phase 11: not checked in Phase 2, so sign-in is GitHub and Google only |
| pgvector version on your project | Iterative scans for HNSW | 0.8.2 on Postgres 17, on the local stack and on the hosted project (checked in Phase 11, 2026-12-16); iterative scans need 0.8.0. |
| EmbeddingGemma 2 on Ollama = same model as Cloudflare's? (U) | Local/production vector compatibility | Phase 5 |

### Phase 1 spike results (2026-12-11)

Measured on a real Workers **Free** account; every request was served from Cloudflare's Singapore data centre. The setup is in [spikes/runtime](../spikes/runtime/README.md).
- **Method:** CPU time per invocation comes from `wrangler tail`. There were three passes; the last two left 1 s between requests, because live tail silently samples bursty traffic.
- **Cleanup:** both Workers were deleted afterwards, which was verified through the API. The raw logs stayed on the development machine.

| Question | Answer (all **M**) |
|---|---|
| Durable Object CPU limit on Free | **Large.** One request used **9.3 s** of CPU and completed. That is consistent with the documented 30 s; the 10 ms figure doesn't apply. |
| CPU of a streamed answer in a Free **Worker** | **Over budget.** 1K tokens took **39 ms** (p50, one write per token), or **10–13 ms** with writes batched per network read. 4K tokens took **204 ms**, or **58 ms** batched. Enforcement comes and goes: in one pass, most streams were cut off at ≈ 10 ms of CPU with HTTP 200 and a truncated body; in the other two passes, every stream finished. |
| The same stream run **inside a Durable Object**, relayed by the Worker | **Fits.** The relaying Worker used **0–1 ms** of CPU. The object used **26 ms** for 1K tokens and **93 ms** for 4K tokens (both one write per token), or **32–41 ms** for 4K tokens with batched writes. Every answer arrived complete. This decides ADR-015. |
| Rate Limiting binding on Free | **Works.** With a limit of 5 per 10 s, 6 requests passed and then the rest were blocked; the limit is approximate by design. ≈ 0–1 ms of CPU. |
| ES256 JWT verification (key cached per isolate) | ≈ **1 ms** of CPU per request (0–6 ms observed). |
| Durable Object round trip (SQLite read + write) | 0 ms of Worker CPU; ≈ 11 ms wall time inside the data centre. |
| EmbeddingGemma 2 batch sizes | Batches of 1, 8, 32 and 64 passages all succeed at 512 dimensions. 64 passages (2,486 tokens) take ≈ 2.1–2.5 s of wall time and 5–6 ms of Worker CPU. The request format is OpenAI-style `{ input, dimensions }`, with a `title: … \| text: …` prefix on documents. Neuron use per batch wasn't measured here; read it from the dashboard in Phase 5. |

Two more findings:
- **The network groups small chunks.** A stream sent one token per chunk arrived about 10 tokens per read.
- **Write batching matters most.** One write per read instead of one per token cut CPU by about 3×.

Local reference only (Node on the development laptop): the pipeline takes 1.41 ms for 1K tokens. This laptop number misses the per-write cost inside the Workers runtime, which is exactly what dominates there.

## 7. Cost-safety checklist (run before every deploy)

- [ ] **No payment method on any account** (Cloudflare, Google, Groq, Supabase, GitHub, Tavily, Exa, Firecrawl).
- [ ] Google project used for Gemini has **no billing account linked**.
- [ ] Cloudflare account on **Workers Free**; **R2 never enabled**.
- [ ] Supabase organization on **Free**.
- [ ] No Upstash or other card-trap services in the stack.
- [ ] No paid model IDs in the registry (a CI test fails if a model lacks a `free: true` entry here).
- [ ] Quota guard enabled and fair-share caps set; daily usage reviewed in the admin dashboard.
- [ ] Nightly encrypted database dump job is green (Supabase Free has no backups).

**First run, for the launch (Phase 11, 2026-12-16):**
- Supabase: the organization's plan is `free`, the project has no add-ons, and it is the organization's only project (Management API).
- Cloudflare: R2 has never been switched on (its API answers 10042, "enable R2 through the dashboard"). The Worker's secrets are only `GROQ_API_KEY`, `SUPABASE_SECRET_KEY` and `TURNSTILE_SECRET_KEY`: no Gemini, Tavily, Exa or Firecrawl key is set, so the live site calls none of them. The deploy token can't read billing, so the plan and payment page are checked by the owner in the dashboard.
- GitHub: the repository is private; this month's Actions used about 512 of the 2,000 free minutes, and the nightly backup adds about 3 a day. With no payment method, GitHub stops jobs at the free amount rather than billing.
- Models: the registry's own CI test passes (free models only); the live answers came from `openai/gpt-oss-120b` on Groq's free plan.
- Quota guard and caps: built in (the model coordinator and the daily caps); the sidebar showed "Messages today 6 / 40" on the live site.
- Backup: tested end to end from a real dump (DEVELOPMENT_STATUS, Phase 11 task 7); its first run on GitHub follows the merge.
- GitHub's billing page (the owner's screenshot): GitHub Free and Copilot Free, $0.00 a month; this month's $3.07 of Actions usage fully covered by the included minutes; no payment due.
- The owner confirmed that no card or UPI mandate has been added to any account used by this project.

## 8. Verification log

| Date | Change |
|---|---|
| 2026-12-16 | Phase 11, the live site: pgvector 0.8.2 confirmed on the hosted project; the cost checklist (§7) run for the launch; the live Worker's CPU time measured: about 4 ms per request at the median, and up to 32 ms on the first request after the Worker has been idle (startup), with no request refused (Cloudflare tolerates occasional overruns, §4). |
| 2026-12-12 | Phase 4 as built: §5 now counts the registry's 2 Groq models (not 3), the answers per day the model picker measured on Workers AI, and the Durable Object requests a turn really makes; the estimate falls to ≈ 250–450 chat turns a day, or roughly 15–30 daily active users. |
| 2026-12-12 | AI providers re-checked for the Phase 4 model registry. Gemini: Google now recommends 4 Hydrogen and 3.5 Flash-Lite, free text-model limits are still unpublished, the docs moved to aistudio.google.com, and `gemini-4-argon` routes to Carbon after 2026-12-15. Groq: two new previews, free limits unchanged. Workers AI: `qwen3.8-27b` is new, deprecated models are still priced, and gpt-oss's answer length defaults to 256 tokens. Ollama: `qwen3.5:4b` is chosen, and context length depends on VRAM. |
| 2026-12-11 | Initial verification of AI providers, search, embeddings, parsing and platforms. Notable changes since earlier assumptions: Groq dropped Llama from Free; Gemini limits no longer published; Brave needs a card; Google Custom Search closed; GitHub Models retired; HF/Mistral/Cerebras free API access gone; EmbeddingGemma 2 on Workers AI at 154 neurons/M; Worker compressed-size cap removed (2026-09-04); GitHub private-repo CI is now a $12 credit; Supabase built-in SMTP limited to team addresses. |
