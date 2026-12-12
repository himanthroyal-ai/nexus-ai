# NEXUS AI — Database Design

> Status: **Phase 0 draft — awaiting approval.** Nothing here is migrated yet.
> Target: Supabase Postgres (free plan, 500 MB) with `pgvector`. All DDL ships as forward-only migrations in `supabase/migrations/`.

## 1. Design principles

1. **Every user-owned row carries `owner_id`.** RLS policies compare it to `(select auth.uid())`; the API never accepts an `owner_id` from the client — it is defaulted from the JWT (`default auth.uid()`) or set by the Worker from the *verified* token subject.
2. **Tenant isolation is enforced by the schema, not just by policies.** Parent tables expose `unique (id, owner_id)`; children reference `(parent_id, owner_id)` with a composite foreign key. A row can therefore never point at another user's parent, even if a policy is wrong or the service key is used.
3. **History is append-only.** Editing a message or regenerating an answer creates a *sibling* in a message tree; nothing is overwritten. This gives branching for free.
4. **`text` + `check` constraints instead of Postgres enums.** Enum changes inside transactions are awkward; check constraints are trivially migratable.
5. **Size-aware.** 500 MB is the hard ceiling. Embeddings use `halfvec` (16-bit) to halve vector storage; logs have retention windows; per-user storage quotas exist from day one (§7).
6. **Server-written tables are read-only to users.** Usage, quota, audit and tool-execution records are written only by the Worker using the secret key, so a user calling the Data API directly cannot forge them.

## 2. Entity overview

```mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : has
    AUTH_USERS ||--|| USER_PREFERENCES : has
    AUTH_USERS ||--o{ PROJECTS : owns
    PROJECTS ||--o{ CONVERSATIONS : groups
    PROJECTS ||--o{ KNOWLEDGE_BASES : groups
    CONVERSATIONS ||--o{ MESSAGES : contains
    MESSAGES ||--o{ MESSAGES : "parent of (branches)"
    MESSAGES ||--o{ MESSAGE_CITATIONS : cites
    MESSAGES ||--o{ MESSAGE_FEEDBACK : rated_by
    AUTH_USERS ||--o{ MEMORY_ITEMS : remembers
    AUTH_USERS ||--o{ DOCUMENTS : uploads
    DOCUMENTS ||--o{ DOCUMENT_CHUNKS : split_into
    KNOWLEDGE_BASES ||--o{ KNOWLEDGE_BASE_DOCUMENTS : includes
    DOCUMENTS ||--o{ KNOWLEDGE_BASE_DOCUMENTS : member_of
    DOCUMENT_CHUNKS ||--o{ MESSAGE_CITATIONS : cited_as
    CONVERSATIONS ||--o{ AGENT_RUNS : runs
    AGENT_RUNS ||--o{ TOOL_EXECUTIONS : steps
    TOOL_DEFINITIONS ||--o{ TOOL_EXECUTIONS : used_by
    MODEL_PROVIDERS ||--o{ MODELS : offers
    MODELS ||--o{ MODEL_USAGE : metered_in
    AUTH_USERS ||--o{ AUDIT_LOGS : acts_in
```

## 3. Tables

Conventions: `id uuid primary key default gen_random_uuid()`, `created_at timestamptz not null default now()`, `updated_at` maintained by a shared trigger. "FK⇢owner" means a composite FK `(x_id, owner_id) references x(id, owner_id) on delete cascade`.

### 3.1 Identity & personalization

| Table | Key columns | Notes |
|---|---|---|
| `auth.users` | managed by Supabase Auth | This **is** the `users` table from the brief. We never duplicate it. |
| `profiles` | `id` (PK, FK → `auth.users` cascade), `display_name` (≤ 80), `avatar_url`, `timezone` (IANA-style name, shape-checked only), `onboarded_at`, `age_confirmed_at` (18+), `terms_accepted_at`, `terms_version` | Created by trigger on signup. The API refuses chat until age and terms are confirmed (Gemini's terms require adult users). **No role column**: admin is `auth.jwt()->'app_metadata'->>'role' = 'admin'`, which only the service key can set. |
| `user_preferences` | `user_id` (PK/FK), `custom_instructions` (≤ 4000), `response_style` (`balanced`/`concise`/`detailed`), `preferred_language` (BCP-47), `default_model` (`auto` or model id), `memory_enabled`, `memory_auto_extract`, `web_search_default`, `allow_training_providers` (bool, default **false**), `theme` | `allow_training_providers` gates providers whose *free* tier may use prompts for training (Gemini; see FREE_TIER_MATRIX §2.1). Even with opt-in, the router never sends them private context (ARCHITECTURE ADR-016). |
| `projects` | `owner_id`, `name` (≤ 120), `description`, `instructions` (≤ 4000), `archived_at` | Sidebar "Projects": groups chats + knowledge bases + project-level instructions. `unique (id, owner_id)`. |

### 3.2 Conversations

| Table | Key columns | Notes |
|---|---|---|
| `conversations` | `owner_id`, `project_id` (FK⇢owner, nullable), `title` (≤ 200), `pinned`, `archived_at`, `active_leaf_id` (→ messages), `summary` (rolling), `summary_through_id`, `summary_token_count`, `model_preference` | `unique (id, owner_id)`. Index `(owner_id, pinned desc, updated_at desc)` for the sidebar; trigram index on `title`. |
| `messages` | `conversation_id` (FK⇢owner), `owner_id`, `parent_id` (self-FK, null for root), `role` (`user`/`assistant`/`tool`/`system`), `content` (≤ 100k chars), `parts` jsonb (attachments, images), `status` (`pending`/`streaming`/`complete`/`error`/`cancelled`), `error_code`, `provider`, `model`, `input_tokens`, `output_tokens`, `latency_ms`, `trace_id`, `checks` jsonb (verification results shown as answer badges), `fallback_from` + `fallback_reason` *(Phase 4: the model chosen or first picked, and why another wrote the answer; both or neither)* | **Tree, not list.** Edit ⇒ new user sibling under the same parent. Regenerate ⇒ new assistant sibling. The visible thread = path from `conversations.active_leaf_id` to the root (recursive CTE RPC `get_thread(leaf_id)`). Indexes: `(conversation_id, created_at)`, `(parent_id)`, GIN on generated `fts tsvector` for chat search. |
| `message_citations` | `message_id` (FK⇢owner), `owner_id`, `ordinal` (the `[n]` marker), `source_type` (`chunk`/`web`/`memory`), `chunk_id` (nullable FK, on delete set null), `memory_id` *(Phase 5; nullable FK, on delete set null)*, `url`, `title`, `quote` (≤ 1000), `verified` (bool) | Normalized so the evaluation engine can measure citation accuracy with SQL. A citation row is only written for a source that was actually retrieved in that turn — the model cannot invent one. A memory's citation (ordinals from 101) holds no quote, so forgetting the memory leaves no copy of its text. |
| `message_feedback` | `message_id` (FK⇢owner), `owner_id`, `rating` (−1/1), `reason` (`incorrect`/`unhelpful`/`unsafe`/`bad_citation`/`other`), `comment` (≤ 2000) | `unique (message_id, owner_id)`. Feeds evaluation datasets. |

### 3.3 Memory

| Table | Key columns | Notes |
|---|---|---|
| `memory_items` | `owner_id`, `kind` (`preference`/`fact`/`episodic`/`instruction`), `content` (≤ 500), `embedding halfvec(512)`, `embedding_model`, `importance` (0–1), `confidence` (0–1), `source_conversation_id` (nullable, on delete set null), `source_message_id`, `pinned` (user-confirmed), `access_count`, `last_accessed_at`, `expires_at` (nullable), `superseded_by` (self-FK, *on delete cascade*: forgetting a memory forgets the versions it replaced) | Users can list, edit, pin and delete every row (memory manager UI). Contradictions are resolved by superseding, not silent overwrite; the replaced version is kept 90 days. Expired rows are purged by the hourly cron. Index `(owner_id, kind)`; vector index strategy in §5. At most 500 live memories per user. |

The **memory policy** (what may be stored) lives in code and is enforced before insert: never raw transcripts, never secrets/credentials/payment data/government IDs, only durable user-centric facts above a confidence threshold, at most *N* new items per conversation turn.

### 3.4 Documents & retrieval

| Table | Key columns | Notes |
|---|---|---|
| `documents` | `owner_id`, `title`, `filename`, `mime_type`, `size_bytes`, `sha256`, `storage_path`, `status` (`uploaded`/`parsing`/`embedding`/`ready`/`failed`), `error`, `parser`, `page_count`, `chunk_count`, `token_count`, `language`, `fts_config text` (default `english`; an allow-listed configuration name, see §9) | `unique (owner_id, sha256)` deduplicates re-uploads. `unique (id, owner_id)`. Original file lives in the private Storage bucket `documents/{owner_id}/{document_id}`. |
| `document_chunks` | `document_id` (FK⇢owner), `owner_id`, `ordinal`, `content` (≤ 8000 chars), `token_count`, `page_start`, `page_end`, `heading_path` (e.g. "2 Methods › 2.1 Data"), `char_start`, `char_end`, `fts tsvector generated always as (to_tsvector(fts_config, content)) stored`, `embedding halfvec(512)`, `embedding_model` | GIN on `fts`; btree `(owner_id, document_id)`; `unique (document_id, ordinal)`. |

**Embedding standard:** `@cf/google/embeddinggemma-2` (Cloudflare Workers AI) truncated to **512 dimensions** (Matryoshka) and re-normalized, stored as `halfvec(512)` = 1,032 bytes per vector. `embedding_model` records `embeddinggemma-2@512`, so a future model change is detectable row by row. Queries and documents use the model's recommended prefixes (`task: search result | query: …` / `title: … | text: …`); this lives in `core.rag`, so ingestion and search can never disagree.
| `knowledge_bases` | `owner_id`, `project_id` (FK⇢owner, nullable), `name`, `description` | `unique (id, owner_id)`. |
| `knowledge_base_documents` | `knowledge_base_id` (FK⇢owner), `document_id` (FK⇢owner), `owner_id`, `added_at` | PK `(knowledge_base_id, document_id)`. Composite FKs guarantee a KB can only contain its owner's documents. |

**Why there is no standalone `embeddings` table.** The brief lists one. Storing vectors inline on `document_chunks` and `memory_items` removes a join from the hottest query, keeps one RLS policy per entity instead of two, and saves per-row overhead against the 500 MB cap. Model migration is still supported: every row records `embedding_model`, and a re-embed migration adds a new column, back-fills it in batches, then swaps. This is ADR-004 in ARCHITECTURE.md; it can be reversed cheaply before Phase 2 if you prefer the separate table.

### 3.5 Agents & tools

| Table | Key columns | Notes |
|---|---|---|
| `tool_definitions` | `id` (text, e.g. `calculator`), `version`, `description`, `input_schema` jsonb, `permission` (`read_only`/`external_read`/`consequential`), `requires_approval`, `enabled` | System-managed mirror of the code registry (code is the source of truth; the table allows admin enable/disable and analytics joins). Read-only to users. |
| `agent_runs` | `owner_id`, `conversation_id` (FK⇢owner), `message_id`, `goal`, `plan` jsonb, `status` (`planning`/`running`/`awaiting_approval`/`succeeded`/`failed`/`cancelled`), `iterations`, `max_iterations`, `trace_id`, `started_at`, `finished_at` | Persisted so a run can pause for user approval and resume in a later request. |
| `tool_executions` | `run_id` (FK⇢owner), `owner_id`, `tool_id` (FK), `step`, `input` jsonb (redacted), `output` jsonb (truncated ≤ 16 KB), `status` (`awaiting_approval`/`running`/`succeeded`/`failed`/`denied`/`timeout`), `error`, `approved_at`, `latency_ms` | Written by the Worker (secret key) only. Users can read their own. |

### 3.6 Models, usage & operations

| Table | Key columns | Notes |
|---|---|---|
| `model_providers` | `id` (`gemini`/`groq`/`workers-ai`/`ollama`), `display_name`, `enabled`, `data_policy` (`no_training`/`may_train_free_tier`), `notes` | Admin-editable overrides on top of the typed registry in code. |
| `models` | `id` (e.g. `groq:llama-3.3-70b-versatile`), `provider_id`, `display_name`, `context_window`, `max_output_tokens`, `capabilities` text[] (`tools`, `vision`, `json`, `audio_in`…), `tier` (`fast`/`balanced`/`reasoning`), `free_limits` jsonb (rpm/rpd/tpm/tpd), `enabled` | Router reads these (cached in the Worker). |
| `model_usage` | `bigint identity` id, `owner_id` (nullable for system work), `provider_id`, `model_id`, `purpose` (`chat`/`title`/`summary`/`memory_extract`/`embed`/`rerank`/`plan`/`verify`/`research`), `input_tokens`, `output_tokens`, `latency_ms`, `outcome` (`ok`/`error`/`rate_limited`/`timeout`/`fallback`), `fallback_from`, `trace_id` | Server-written. Raw rows kept 30 days, then rolled up into `model_usage_daily` (provider, model, day, purpose, counts, tokens, p50/p95 latency). |
| `user_daily_usage` | PK `(user_id, day)`, `messages`, `tokens`, `web_searches`, `documents_ingested` | Fair-share caps so one user cannot exhaust the shared free quota. Server-written. |
| `audit_logs` | `bigint identity` id, `actor_id`, `action` (e.g. `memory.delete`, `document.delete`, `tool.approve`, `account.delete`, `admin.model.disable`), `target_type`, `target_id`, `ip_hash` (salted), `metadata` jsonb (no content, no secrets) | Insert-only (no update/delete policy for anyone but retention cron). Users can read their own entries. Kept 180 days. |

## 4. Row Level Security matrix

All tables have RLS **enabled**; `anon` has no grants on any application table.

| Table | `select` | `insert` | `update` | `delete` |
|---|---|---|---|---|
| profiles, user_preferences | own | trigger only | own (no role fields exist) | via account deletion |
| projects, conversations, knowledge_bases | own | own | own | own |
| messages | own | own: a `user` message, or an empty `pending` assistant placeholder¹ | own: an unfinished answer may only become `cancelled` (column grant: `status`) | own (cascade from conversation) |
| message_citations | own | — (service, `finalize_turn`) | — | cascade |
| message_feedback, memory_items | own | own | own | own |
| documents | own | — (service, until the Phase 6 upload pipeline) | own (`title` only) | own |
| document_chunks | own | — (service) | — (service) | cascade |
| knowledge_base_documents | own | own | — | own |
| tool_definitions, model_providers, models | all authenticated | — (service) | admin² | — |
| agent_runs, tool_executions | own | — (service) | — (service) | cascade |
| model_usage, user_daily_usage | own | — (service) | — (service) | — |
| audit_logs | own | — (service) | — | — (retention cron) |

"own" = `owner_id = (select auth.uid())` (the sub-select form is evaluated once per statement — Supabase's recommended pattern for RLS performance). ¹ Answers, `system` and `tool` messages are written only by the server (`finalize_turn`), so nobody can plant instructions or fake answers in a conversation through the Data API (§9). ² `(select auth.jwt()->'app_metadata'->>'role') = 'admin'`.

**Service key discipline:** the Worker holds the secret key only for server-written tables and admin work. When it uses that key it must set `owner_id` from the verified JWT `sub` — never from the request — and a unit test asserts no service-key code path reads `owner_id` from request input.

RLS isolation is tested with pgTAP (`supabase/tests/`) in CI: user A must get zero rows / permission errors for every table and every RPC when targeting user B's data.

## 5. Database functions (RPCs)

A request gets at most 50 external subrequests, and every round trip to Postgres delays the answer. So each phase of a chat turn is **one round trip**, and Postgres does the joins, sorting and scoring. That also keeps CPU work out of the `TurnRunner` that runs the turn (ADR-015).

**Execution grants:**
- **User RPCs** are `security invoker`, so RLS applies, and are called with the user's JWT.
- **System RPCs** are executable **only by `service_role`**. The Worker calls them with the secret key, passing the owner id taken from the verified JWT; composite FKs guarantee the rows are consistent.
- Every function sets `search_path = ''`.

| Function | Caller | Purpose |
|---|---|---|
| `begin_turn(conversation_id, parent_id, content, capacity_left?, query_embedding?, embedding_model?, kb_ids?)` | user | Inserts the user message and an assistant placeholder. Returns the active thread, rolling summary, preferences, and memory + chunk candidates when an embedding is supplied *(memories: Phase 5; the nearest 8 by the same embedding model, plus up to 8 standing ones; none while memory is off)*. Refuses once the daily cap is reached; *(Phase 4)* `capacity_left`, the share of today's free model capacity left, lowers that cap below half. |
| `finalize_turn(owner_id, assistant_id, content, status, citations, checks, usage)` | system | Completes the assistant message, writes citations, `model_usage` and `user_daily_usage` in one transaction. |
| `begin_regenerate(conversation_id, assistant_id, capacity_left?)` | user | *(Phase 3)* Adds a pending answer beside an existing one, for a new answer to the same question. The old answer stays navigable. The same daily cap applies. |
| `daily_usage(capacity_left?)` | user | *(Phase 4)* The caller's answers today, the cap in force and the full cap, for the sidebar's meter. |
| `save_summary(owner_id, conversation_id, summary, through_id, token_count)` | system | *(Phase 3)* Stores the rolling summary of a conversation's older turns. |
| `insert_chunks(document_id, chunks jsonb)` | user | Batch insert of chunks with embeddings during ingestion. |
| `agent_checkpoint(owner_id, run_id, state, steps jsonb)` | system | Buffered write of agent run state and tool executions. |
| `save_memories(owner_id, conversation_id, message_id, model, memories, duplicate_similarity?)` | system | *(Phase 5)* Saves up to 3 screened memories from a turn in one transaction: new ones, reinforcements of identical or near-identical text, and replacements. Nothing while memory or automatic remembering is off, and nothing new past 500. |
| `forget_memories(owner_id, memory_id?)` | system | *(Phase 5)* Forgets one memory or all of them, and writes the audit log entry (a count, never the text). |
| `rollup_usage()`, `purge_expired_memories()`, `keepalive()` | system (cron) | Maintenance done inside Postgres, because cron Workers also get only 10 ms of CPU. |

**Retrieval functions** (`security invoker`):

| Function | Purpose |
|---|---|
| `hybrid_search_chunks(query_embedding halfvec, query_text text, kb_ids uuid[], match_count int, rrf_k int default 60, semantic_weight real, keyword_weight real)` | Full-text (`websearch_to_tsquery`) and vector (cosine) candidate lists, each limited to the caller's rows and selected KBs, fused with **Reciprocal Rank Fusion**. Returns chunk + document metadata for citations. Reranking happens afterwards in the Worker. |
| `match_memories(query halfvec, model text, count int)` | Candidate memories by exact cosine similarity, for a regenerated answer (`begin_turn` returns them for a new message): the nearest, plus the standing ones. The floor and the final scoring (similarity × importance × recency decay × pin boost) are done in testable TypeScript. |
| `get_thread(leaf_id uuid)` | Recursive CTE returning the root→leaf path for the active branch. |
| `search_conversations(p_query text, p_limit int default 20)` | *(Built in Phase 3.)* Sidebar search. It finds titles that contain the typed text (`ILIKE`, served by the trigram index) and messages that contain its words (full text, `websearch_to_tsquery`). Each hit comes back with a snippet of its best-matching message. See §10. |

**Vector index strategy.** User data is filtered by `owner_id` (and KB) *before* similarity ranking. At free-tier scale a user has at most a few thousand chunks, so an **exact** scan over that filtered set is both fast (single-digit ms at 512 dimensions) and has perfect recall. A global HNSW index would rank across *all* users first and filter afterwards, which can silently drop a user's results. We therefore start without HNSW and add it (`halfvec_cosine_ops`, with pgvector iterative scans) only if measurements show per-user scans getting slow. This decision is benchmarked in Phase 12. (pgvector limits for reference: HNSW indexes `halfvec` up to 4,000 dimensions; Supabase ships pgvector ≥ 0.7.0, which introduced `halfvec`.)

## 6. Storage buckets

| Bucket | Access | Path | Limits |
|---|---|---|---|
| `documents` (private) | Storage RLS: `(storage.foldername(name))[1] = auth.uid()::text` | `{owner_id}/{document_id}/{sanitized_filename}` | Upload via short-lived **signed upload URL** issued by the Worker after validation. App cap 20 MB per file (platform cap is 50 MB; total Storage is 1 GB, shared by all users). |
| `attachments` (private) | same pattern | `{owner_id}/{message_id}/{file}` | Images for multimodal chat. |

Storage objects are not removed by SQL cascades, so account/document deletion enqueues explicit Storage deletes (and an audit entry).

## 7. Capacity budget (500 MB database)

| Item | Approx. size | Budget |
|---|---|---|
| Chunk (≈ 500 tokens text + tsvector + `halfvec(512)` + overhead) | ~4.3 KB | 300 MB → ~70k chunks total |
| Message (avg) | ~1.2 KB | 100 MB → ~80k messages |
| Memories | ~2 KB | 20 MB → ~10k memories |
| Logs (30-day raw usage, 180-day audit) | — | ≤ 40 MB |
| Supabase system/auth overhead | — | ~40 MB |

Default per-user quotas (configurable, enforced server-side): 25 documents, 3,000 chunks, 500 memories. The admin dashboard shows database size against the 500 MB cap and alerts at 80%.

**Two harder limits sit behind the 500 MB quota:**
- **Disk.** The Free disk is a fixed 2 GB and the database turns **read-only at 95% usage, WAL included**. Bulk operations (re-embedding, large deletes) therefore run in small batches.
- **Backups.** Free has none. A nightly GitHub Actions job runs `supabase db dump` and stores the dump **encrypted** (see SECURITY §9).

## 8. Migrations policy

- Forward-only SQL files `supabase/migrations/<timestamp>_<name>.sql`, generated with the Supabase CLI and reviewed in PRs.
- Backward compatible by default: add columns nullable/with defaults → back-fill → enforce; never rename/drop in the same release that stops using a column.
- Every migration is applied to a local Supabase (Docker) in CI, followed by pgTAP RLS tests, before `supabase db push` to production. Since Phase 2 the same CI job also lints the schema, runs the security advisors and checks that the generated TypeScript types match.
- Seed data (`supabase/seed.sql`): providers, models, tool definitions — no user data.

## 9. Phase 2 implementation notes

Decisions made while writing the migrations, beyond what the sections above planned:

- **Only the server writes answers.** Through the Data API a user can insert just two kinds of message: their own `user` message, or an empty `pending` assistant placeholder. The only change they can make is to stop an unfinished answer (`cancelled`). Answer text and every `system` or `tool` message are written by `finalize_turn` with the secret key. Without this, a user could plant fake instructions or answers in their own history and replay them to the model; the prompt builder (Phase 3) also replays only `user` and `assistant` rows.
- **Citations are written by the server** (`finalize_turn`), and a chunk citation must point at the same owner's chunk (composite foreign key). Deleting the document keeps the quote and sets `chunk_id` to null.
- **The server creates document rows for now.** Users can read, rename and delete their documents; creating one waits for the Phase 6 upload pipeline, which validates the file first.
- **`fts_config` is `text`, not `regconfig`:** an allow-listed configuration name, turned into a `regconfig` by `private.text_search_config()` (`simple` when none fits).
- **`profiles.timezone` is shape-checked only** (an IANA-style name of at most 64 characters). Code that formats dates with it falls back to UTC for a zone it doesn't know.
- **Advisor notes at info level are accepted for now:** some foreign keys have no index of their own, and some indexes are unused on an empty database. Phase 12 re-checks both with real data. There are no warnings at warning level or above, and CI fails if one appears.

## 10. Phase 3 implementation notes

The chat engine's migrations (`20261211130000_chat_engine.sql`, `20261211140000_chat_search.sql`) made these decisions:

- **Every turn starts with the same checks** (`private.open_turn`, used by `begin_turn` and `begin_regenerate`):
  - the caller is signed in;
  - they have confirmed 18+ and accepted the terms;
  - the conversation is theirs (someone else's reads as not found);
  - they are under the daily cap: **40 messages per UTC day** (`private.daily_message_cap()`, FREE_TIER_MATRIX §5), so one user can't use up the shared free quota.
- **An answer left open is closed when the next turn begins.** The `TurnRunner` runs one turn at a time per conversation. So an answer still `pending` or `streaming` at that point belongs to a run that died, and it is saved as `cancelled` rather than left "writing" forever.
- **`finalize_turn` refuses an answer that is no longer open** (`assistant_message_not_open`). The `TurnRunner` treats that as "already closed": the user stopped it, or a newer turn closed it. It is not an error.
- **A failed answer that used no tokens doesn't count against the daily cap.**
- **A turn gets at most the latest 100 messages of its thread.** That is far more than any context budget can hold; the rolling summary covers anything older.
- **`begin_turn` doesn't take knowledge bases yet.** It takes the message's embedding and returns memory candidates since Phase 5; document candidates arrive in Phase 6.
- **Rolling summaries are written only by the server** (`save_summary`, secret key only). A user can't edit them, so they can't carry instructions into later prompts.
- **Starting a turn, renaming and pinning move a chat to the top of the sidebar.** Each one changes the conversation row, so the `updated_at` trigger runs.
- **Chat search** (`search_conversations`):
  - The query is 1–200 characters; the API asks for 20 results by default and at most 50.
  - Titles are matched literally: `%`, `_` and `\` typed by the user are escaped.
  - Messages use the `simple` text-search configuration: no stemming, so it works the same in any language.
  - Only `user` and `assistant` messages are searched, and archived chats are left out.
  - Title matches come first, then the best message rank, then the most recent.
  - The snippet marks each match with the private-use characters U+E000 and U+E001. The UI turns those into highlights and shows everything else as plain text, so a message can't inject markup into the sidebar.
  - Row Level Security keeps every search to the caller's own chats. 17 pgTAP tests cover it, including another user's chats and anonymous callers.
