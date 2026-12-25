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
    AUTH_USERS ||--o{ ATTACHMENTS : uploads
    MESSAGES ||--o{ MESSAGE_ATTACHMENTS : shows
    ATTACHMENTS ||--o{ MESSAGE_ATTACHMENTS : shown_in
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
| `private.signup_invites` | `email` (PK, lower-case and trimmed, ≤ 320), `created_at` | *(Phase 11)* The addresses that may create an account while sign-up is invite-only (SECURITY §2). Sign-up has been open since 2026-12-25; the list is kept for closing it again. Not in the Data API; Auth's hook may read it, `invite_signup` adds to it, and nobody else may read or change it. |
| `profiles` | `id` (PK, FK → `auth.users` cascade), `display_name` (≤ 80), `avatar_url`, `timezone` (IANA-style name, shape-checked only), `onboarded_at`, `age_confirmed_at` (18+), `terms_accepted_at`, `terms_version` | Created by trigger on signup. The API refuses chat until age and terms are confirmed (Gemini's terms require adult users). **No role column**: admin is `auth.jwt()->'app_metadata'->>'role' = 'admin'`, which only the service key can set. |
| `user_preferences` | `user_id` (PK/FK), `custom_instructions` (≤ 4000), `response_style` (`balanced`/`concise`/`detailed`), `preferred_language` (BCP-47; default `und`, "undetermined": answer in the language of each message; any other tag: always answer in it unless asked otherwise), `default_model` (`auto` or model id), `memory_enabled`, `memory_auto_extract`, `web_search_default`, `allow_training_providers` (bool, default **false**), `theme` | `allow_training_providers` gates providers whose *free* tier may use prompts for training (Gemini; see FREE_TIER_MATRIX §2.1). Even with opt-in, the router never sends them private context (ARCHITECTURE ADR-016). |
| `projects` | `owner_id`, `name` (≤ 120), `description`, `instructions` (≤ 4000), `archived_at` | Sidebar "Projects": groups chats + knowledge bases + project-level instructions. `unique (id, owner_id)`. Up to 50 per person (trigger `limit_projects`, Phase 9). Deleting one keeps its chats and knowledge bases, which go back to Personal (`on delete set null`). |

### 3.2 Conversations

| Table | Key columns | Notes |
|---|---|---|
| `conversations` | `owner_id`, `project_id` (FK⇢owner, nullable), `title` (≤ 200), `pinned`, `archived_at`, `active_leaf_id` (→ messages), `summary` (rolling), `summary_through_id`, `summary_token_count`, `model_preference`, `private_context` *(Phase 6: an answer was written from the user's memories or documents, so later prompts and the summary avoid providers that may train on prompts; set by `finalize_turn`, never cleared, not writable by users)* | `unique (id, owner_id)`. Index `(owner_id, pinned desc, updated_at desc)` for the sidebar; trigram index on `title`. Up to 5,000 per person, archived ones included (trigger `limit_conversations`, Phase 10). |
| `messages` | `conversation_id` (FK⇢owner), `owner_id`, `parent_id` (self-FK, null for root), `role` (`user`/`assistant`/`tool`/`system`), `content` (≤ 100k chars), `parts` jsonb (attachments, images), `status` (`pending`/`streaming`/`complete`/`error`/`cancelled`), `error_code`, `provider`, `model`, `input_tokens`, `output_tokens`, `latency_ms`, `trace_id`, `checks` jsonb (verification results shown as answer badges), `fallback_from` + `fallback_reason` *(Phase 4: the model chosen or first picked, and why another wrote the answer; both or neither)* | **Tree, not list.** Edit ⇒ new user sibling under the same parent. Regenerate ⇒ new assistant sibling. The visible thread = path from `conversations.active_leaf_id` to the root (recursive CTE RPC `get_thread(leaf_id)`). Indexes: `(conversation_id, created_at)`, `(parent_id)`, GIN on generated `fts tsvector` for chat search. A person's own token may write at most 100 user messages and 500 in all a UTC day, and a user message of at most 32,000 characters (trigger `limit_messages`, Phase 10). |
| `message_citations` | `message_id` (FK⇢owner), `owner_id`, `ordinal` (the `[n]` marker), `source_type` (`chunk`/`web`/`memory`), `chunk_id` (nullable FK, on delete set null), `memory_id` *(Phase 5; nullable FK, on delete set null)*, `url`, `title`, `quote` (≤ 1000), `verified` (bool; null: not checked, as the source is in another language than the answer) | Normalized so the evaluation engine can measure citation accuracy with SQL. A citation row is only written for a source that was actually retrieved in that turn — the model cannot invent one. A memory's citation (ordinals from 101) holds no quote, so forgetting the memory leaves no copy of its text. *(Phase 6)* A passage's citation keeps its quote and its document's title until the document is deleted: then the trigger `forget_cited_passage` clears both with the link, and the `[n]` says its source was deleted. |
| `message_feedback` | `message_id` (FK⇢owner), `owner_id`, `rating` (−1/1), `reason` (`incorrect`/`unhelpful`/`unsafe`/`bad_citation`/`other`), `comment` (≤ 2000) | `unique (message_id, owner_id)`. Feeds evaluation datasets. |
| `attachments` *(Phase 8)* | `owner_id`, `conversation_id` (FK⇢owner, null until sent), `storage_path` (unique), `mime_type` (`image/png`/`image/jpeg`/`image/webp`), `size_bytes` (≤ 5 MB), `status` (`uploading`/`ready`), `width`, `height` (≤ 2,048, read by the Worker from the file), `ready_at` | A picture for a message. Ready ⇔ its size was read; only a ready one can be sent, and sending ties it to one conversation. See §13. |
| `message_attachments` *(Phase 8)* | PK `(message_id, attachment_id)`, `owner_id`, `position` (0–3, unique per message) | Which pictures a user message sent, in order. A join table, so an edited message (a new sibling) sends the same pictures again without copying them. |

### 3.3 Memory

| Table | Key columns | Notes |
|---|---|---|
| `memory_items` | `owner_id`, `kind` (`preference`/`fact`/`episodic`/`instruction`), `content` (≤ 500), `embedding halfvec(512)`, `embedding_model`, `importance` (0–1), `confidence` (0–1), `source_conversation_id` (nullable, on delete set null), `source_message_id`, `pinned` (user-confirmed), `access_count`, `last_accessed_at`, `expires_at` (nullable), `superseded_by` (self-FK, *on delete cascade*: forgetting a memory forgets the versions it replaced) | Users can list, edit, pin and delete every row (memory manager UI). Contradictions are resolved by superseding, not silent overwrite; the replaced version is kept 90 days. Expired rows are purged by the hourly cron. Index `(owner_id, kind)`; vector index strategy in §5. At most 500 live memories per user. A person's own token may keep at most 500 rows, replaced ones counting (trigger `limit_memory_items`, Phase 10). |

The **memory policy** (what may be stored) lives in code and is enforced before insert: never raw transcripts, never secrets/credentials/payment data/government IDs, only durable user-centric facts above a confidence threshold, at most *N* new items per conversation turn.

### 3.4 Documents & retrieval

| Table | Key columns | Notes |
|---|---|---|
| `documents` | `owner_id`, `title`, `filename`, `mime_type`, `size_bytes`, `sha256`, `storage_path`, `status` (`uploaded`/`parsing`/`embedding`/`ready`/`failed`), `error`, `parser`, `page_count`, `chunk_count`, `token_count`, `language`, `fts_config text` (default `english`; an allow-listed configuration name, see §9), `flagged_chunks`, `batch_claimed_until` (a batch of its passages is being embedded until then, §11) | `unique (owner_id, sha256)` deduplicates re-uploads. `unique (id, owner_id)`. Original file lives in the private Storage bucket `documents` at `{owner_id}/{document_id}/original.{ext}` (§6). |
| `document_chunks` | `document_id` (FK⇢owner), `owner_id`, `ordinal`, `content` (≤ 8000 chars), `token_count`, `page_start`, `page_end`, `heading_path` (e.g. "2 Methods › 2.1 Data"), `char_start`, `char_end`, `fts tsvector generated always as (heading_path at weight A ‖ content) stored`, `embedding halfvec(512)`, `embedding_model`, `flagged` (reads like instructions, SECURITY §6.4) | GIN on `fts`; btree `(owner_id, document_id)`; `unique (document_id, ordinal)`. `embedding` is stored `plain` and `fts` `main`, so search reads both from the row (§11). |

**Embedding standard:** `@cf/google/embeddinggemma-2` (Cloudflare Workers AI) truncated to **512 dimensions** (Matryoshka) and re-normalized, stored as `halfvec(512)` = 1,032 bytes per vector. `embedding_model` records `embeddinggemma-2@512`, so a future model change is detectable row by row. Queries and documents use the model's recommended prefixes (`task: search result | query: …` / `title: … | text: …`); this lives in `core.rag`, so ingestion and search can never disagree.
| `knowledge_bases` | `owner_id`, `project_id` (FK⇢owner, nullable), `name`, `description` | `unique (id, owner_id)`. Up to 50 per person (trigger `limit_knowledge_bases`). |
| `knowledge_base_documents` | `knowledge_base_id` (FK⇢owner), `document_id` (FK⇢owner), `owner_id`, `added_at` | PK `(knowledge_base_id, document_id)`. Composite FKs guarantee a KB can only contain its owner's documents. |

**Why there is no standalone `embeddings` table.** The brief lists one. Storing vectors inline on `document_chunks` and `memory_items` removes a join from the hottest query, keeps one RLS policy per entity instead of two, and saves per-row overhead against the 500 MB cap. Model migration is still supported: every row records `embedding_model`, and a re-embed migration adds a new column, back-fills it in batches, then swaps. This is ADR-004 in ARCHITECTURE.md; it can be reversed cheaply before Phase 2 if you prefer the separate table.

### 3.5 Agents & tools

| Table | Key columns | Notes |
|---|---|---|
| `tool_definitions` | `id` (text, e.g. `calculator`), `version`, `description`, `input_schema` jsonb, `permission` (`read_only`/`external_read`/`consequential`), `requires_approval`, `enabled` | System-managed mirror of the code registry (code is the source of truth; the table allows admin enable/disable and analytics joins). Read-only to users. |
| `agent_runs` | `owner_id`, `conversation_id` (FK⇢owner), `message_id`, `goal`, `plan` jsonb, `status` (`planning`/`running`/`awaiting_approval`/`paused`/`succeeded`/`failed`/`cancelled`), `iterations`, `max_iterations`, `tool_calls`, `passage_ids` uuid[], `memory_ids` uuid[], `state` jsonb (≤ 512 KB), `error_code`, `trace_id`, `started_at`, `finished_at` | Persisted so a run can pause for user approval, or for the next request, and resume in a later request. *(Phase 7)* `state` is what the Worker carries on from, and `memory_ids` the memories its first prompt held. Users can't read either, and `state` is dropped when the run ends (§12). |
| `tool_executions` | `run_id` (FK⇢owner), `owner_id`, `step` (< 500), `kind` (`plan`/`tool`/`check`), `tool_id` (FK), or `tool_name` for a name that is no tool, `call_id`, `input` jsonb (redacted, ≤ 16 KB), `output` jsonb (truncated ≤ 16 KB), `summary`, `action` (what the user approves), `status` (`awaiting_approval`/`running`/`succeeded`/`failed`/`denied`/`timeout`/`cancelled`), `error_code`, `error`, `approved_at`, `latency_ms` | Written by the Worker (secret key) only. Users can read their own. |

### 3.6 Models, usage & operations

| Table | Key columns | Notes |
|---|---|---|
| `model_providers` | `id` (`gemini`/`groq`/`workers-ai`/`ollama`), `display_name`, `enabled`, `data_policy` (`no_training`/`may_train_free_tier`), `notes` | Admin-editable overrides on top of the typed registry in code. |
| `models` | `id` (e.g. `groq:llama-3.3-70b-versatile`), `provider_id`, `display_name`, `context_window`, `max_output_tokens`, `capabilities` text[] (`tools`, `vision`, `json`, `audio_in`…), `tier` (`fast`/`balanced`/`reasoning`), `free_limits` jsonb (rpm/rpd/tpm/tpd), `enabled` | Router reads these (cached in the Worker). |
| `model_usage` | `bigint identity` id, `owner_id` (nullable for system work), `provider_id`, `model_id`, `purpose` (`chat`/`title`/`summary`/`memory_extract`/`embed`/`rerank`/`plan`/`verify`/`research`), `input_tokens`, `output_tokens`, `latency_ms`, `outcome` (`ok`/`error`/`rate_limited`/`timeout`/`fallback`), `fallback_from`, `trace_id` | Server-written. Raw rows kept 30 days, then rolled up into `model_usage_daily` (provider, model, day, purpose, counts, tokens, p50/p95 latency). |
| `model_switches` *(Phase 9)* | PK `model_id` (the registry id, `provider:model`), `enabled`, `changed_by` (`auth.users`, `on delete set null`), `changed_at` | Models an administrator switched off or on again, for everyone. A model with no row is on. `changed_by` and `changed_at` are set by a trigger, whatever the request says; every change writes an `admin.model_switch` audit entry. Read at each message, and by the model list. |
| `user_daily_usage` | PK `(user_id, day)`, `messages`, `tokens`, `web_searches`, `documents_ingested`, `chunks_indexed`, `images_uploaded`, `speech_seconds` *(Phase 8)* | Fair-share caps so one user cannot exhaust the shared free quota. Server-written. |
| `audit_logs` | `bigint identity` id, `actor_id`, `action` (e.g. `memory.delete`, `document.delete`, `tool.approve`, `account.delete`, `admin.model_switch`), `target_type`, `target_id`, `ip_hash` (salted), `metadata` jsonb (no content, no secrets) | Insert-only (no update/delete policy for anyone but retention cron). Users can read their own entries. Kept 180 days. |

## 4. Row Level Security matrix

All tables have RLS **enabled**; `anon` has no grants on any application table.

| Table | `select` | `insert` | `update` | `delete` |
|---|---|---|---|---|
| profiles, user_preferences | own | trigger only | own (no role fields exist) | via account deletion |
| projects, conversations, knowledge_bases | own | own | own | own |
| messages | own | own: a `user` message, or an empty `pending` assistant placeholder¹ | own: an unfinished answer may only become `cancelled` (column grant: `status`) | own (cascade from conversation) |
| message_citations | own | — (service, `finalize_turn`) | — | cascade |
| message_feedback, memory_items | own | own | own | own |
| attachments, message_attachments | own | — (service; `begin_turn` links the caller's own to their message) | — (service; `begin_turn` sets `conversation_id`) | — (service; cascade) |
| documents | own | — (service, until the Phase 6 upload pipeline) | own (`title` only) | own |
| document_chunks | own | — (service) | — (service) | cascade |
| knowledge_base_documents | own | own | — | own |
| tool_definitions, model_providers, models | all authenticated | — (service) | admin² | — |
| model_switches *(Phase 9)* | all authenticated | admin² (`switch_model`) | admin² (`enabled` only) | — |
| agent_runs, tool_executions | own (runs: every column but `state` and `memory_ids`) | — (service) | — (service) | cascade |
| model_usage, user_daily_usage | own | — (service) | — (service) | — |
| audit_logs | own | — (service) | — | — (retention cron) |

"own" = `owner_id = (select auth.uid())` (the sub-select form is evaluated once per statement — Supabase's recommended pattern for RLS performance). ¹ Answers, `system` and `tool` messages are written only by the server (`finalize_turn`), so nobody can plant instructions or fake answers in a conversation through the Data API (§9). ² `(select auth.jwt()->'app_metadata'->>'role') = 'admin'`.

**Signed-in sessions only** *(Phase 9)*: on top of the matrix, every table in `public` and `storage.objects` has one more policy, `restrictive` and for every command, so it applies whatever the others allow. It lets a token through only while `private.session_allowed()` holds:
- the session its `session_id` names still exists in `auth.sessions`, belongs to its `sub` and hasn't passed `not_after`, so a device that was signed out gets nothing, though its access token lasts up to an hour more;
- *(Phase 10)* its user still exists in `auth.users`, isn't banned (`banned_until` unset or past) and isn't deleted (`deleted_at` unset), so a banned account gets nothing at once (migration `20261216040000_banned_accounts.sql`);
- and the token has passed the second factor (`aal = 'aal2'`), unless the user has no verified factor in `auth.mfa_factors`.

The check runs once per statement. A pgTAP test fails when a table in `public` lacks the policy, so a new table can't forget it.

**Service key discipline:** the Worker holds the secret key only for server-written tables and admin work. When it uses that key it must set `owner_id` from the verified JWT `sub` — never from the request — and a unit test asserts no service-key code path reads `owner_id` from request input.

RLS isolation is tested with pgTAP (`supabase/tests/`) in CI: user A must get zero rows / permission errors for every table and every RPC when targeting user B's data.

## 5. Database functions (RPCs)

A request gets at most 50 external subrequests, and every round trip to Postgres delays the answer. So each phase of a chat turn is **one round trip**, and Postgres does the joins, sorting and scoring. That also keeps CPU work out of the `TurnRunner` that runs the turn (ADR-015).

**Execution grants:**
- **User RPCs** are `security invoker`, so RLS applies, and are called with the user's JWT.
- **System RPCs** are executable **only by `service_role`**. The Worker calls them with the secret key, passing the owner id taken from the verified JWT; composite FKs guarantee the rows are consistent.
- **Admin RPCs** *(Phase 9)* are called with an administrator's JWT and refuse any other (`admin_only`, 42501): `app_metadata.role` is set only with the secret key, never by the user.
- Every function sets `search_path = ''`.

| Function | Caller | Purpose |
|---|---|---|
| `begin_turn(conversation_id, parent_id, content, capacity_left?, query_embedding?, embedding_model?)` | user | Inserts the user message and an assistant placeholder. Returns the active thread, rolling summary, preferences, and memory candidates when an embedding is supplied *(Phase 6: and whether the conversation holds private context. Documents are searched by `hybrid_search_chunks`, called beside it, not by `begin_turn`: DEVELOPMENT_STATUS, deviation 27)* *(memories: Phase 5; the nearest 8 by the same embedding model, plus up to 8 standing ones; none while memory is off)*. Refuses once the daily cap is reached; *(Phase 4)* `capacity_left`, the share of today's free model capacity left, lowers that cap below half. |
| `finalize_turn(owner_id, assistant_id, content, status, citations, checks, usage, private_context?)` | system | Completes the assistant message, writes citations, `model_usage` and `user_daily_usage` in one transaction. *(Phase 6)* Saves passage citations and the server's checks, and marks the conversation `private_context` when the prompt held memories or passages (§11). |
| `begin_regenerate(conversation_id, assistant_id, capacity_left?)` | user | *(Phase 3)* Adds a pending answer beside an existing one, for a new answer to the same question. The old answer stays navigable. The same daily cap applies. |
| `daily_usage(capacity_left?)` | user | *(Phase 4)* The caller's answers today, the cap in force and the full cap, for the sidebar's meter. |
| `save_summary(owner_id, conversation_id, summary, through_id, token_count)` | system | *(Phase 3)* Stores the rolling summary of a conversation's older turns. |
| `create_document(owner_id, title, filename, mime_type, size_bytes, sha256, parser, page_count, language, fts_config, chunk_count, token_count)` | system | *(Phase 6)* Starts a document read in the browser, within the limits (§7). The same file again finds the same document: ready (`exists`), still being indexed (`resumed`, with the passages already saved) or failed (started over under the same id). |
| `claim_document_chunks(owner_id, document_id, ordinals int[])`, `release_document_chunks(owner_id, document_id)` | system | *(Phase 6)* Called before a batch is embedded. Returns which of its passages the document still lacks, with the document's title and passage count, and claims the document for 30 seconds: another batch meanwhile raises `document_busy`. So no passage is embedded twice. Release ends a claim whose batch wasn't saved. |
| `insert_document_chunks(owner_id, document_id, model, chunks jsonb)` | system | *(Phase 6)* Up to 16 passages with their embeddings. Sending one again replaces it, so batches can be retried and uploads resumed. Saving ends the document's claim. |
| `finish_document(owner_id, document_id)`, `fail_document(owner_id, document_id, error)` | system | *(Phase 6)* Marks a document ready once every passage is in, or failed with a short error code, dropping its passages. |
| `delete_document(owner_id, document_id)` | system | *(Phase 6)* Deletes a document, with its passages and its places in knowledge bases, and writes the audit entry (its size and passage count, never its name). Returns its file's path, for the Worker to delete from Storage. |
| `agent_checkpoint(owner_id, run_id, run, steps?, answer?)` | system | *(Phase 7)* Saves a run's progress in one round trip: its status and counters, up to 50 steps added or changed, and the answer's text so far. The first checkpoint starts the run, and only for the owner's answer still being written. A run waiting for approval waits on exactly one step. A run that ends drops its state and cancels the steps it left unfinished. A run that had already ended (its answer was stopped) returns its status unchanged, which tells the Worker to stop. The first checkpoint also saves the memories the run's prompt held (`memory_ids`) (§12). |
| `resume_agent_run(owner_id, conversation_id, run_id, decision?)` | system | *(Phase 7)* Carries on a paused run, or one waiting for approval with the owner's decision (`approve` or `deny`), taken once, and only through the run's own conversation. Returns the run with its state, the step decided, the passages its answer may cite, by number, and the turn's context: the conversation, its thread up to the question, the user's settings, and the memories the run's prompt held (§12). |
| `save_memories(owner_id, conversation_id, message_id, model, memories, duplicate_similarity?, asked?)` | system | *(Phase 5)* Saves up to 3 screened memories from a turn in one transaction: new ones, reinforcements of identical or near-identical text, and replacements. Nothing while memory or automatic remembering is off, and nothing new past 500. *(Phase 7)* With `asked`, a memory the user asked for and approved word for word (the `save_memory` tool): automatic remembering being off doesn't stop it, but memory being off still does. |
| `claim_web_search(owner_id, capacity_left?)` | system | *(Phase 8)* Counts one web search against the owner's share for the UTC day, as the search starts. The share is 15, or less when `capacity_left`, the share of the month's keyed search allowance left against the share of the month left, falls below half. Returns the searches left; past the share it raises `web_search_limit_reached` and counts nothing. A search that fails after its claim stays counted. |
| `claim_speech(owner_id, seconds)`, `release_speech(owner_id, day, seconds)` | system | *(Phase 8)* Counts a recording's measured length (1–120 s, at least 10 counted) against the owner's 15 minutes of speech for the UTC day, before any provider hears it; returns the seconds left and the day. Past the allowance it raises `speech_daily_limit_reached` and counts nothing. `release_speech` gives a claim back, to the day it was made on, when no provider could hear the recording. |
| `export_my_data()` | user | *(Phase 9)* Everything the caller's rows hold, as one JSON document built in Postgres, so the Worker passes it on without parsing it. Columns are named, never `*`, so a new column joins the export only when added here. Embeddings, search indexes, passages' text and a task's resume state are left out. |
| `account_deleted(user_id)` | system | *(Phase 9)* Called after the Worker deletes the Auth user, whose rows cascade. Refuses while the profile still exists, writes the `account.delete` audit entry, and returns the account's files in both buckets for the Worker to delete. |
| `session_ok()` | user | *(Phase 9)* Whether the caller's session is still allowed (the check above). The Worker asks it before deleting an account, which it does with the secret key, past the policies. |
| `my_sessions()` | user | *(Phase 9)* The devices signed in to the caller's account, from `auth.sessions`: when each signed in, when it was last active, its browser's description and whether it is the caller's. This device first, at most 50, no addresses. Empty for a session that isn't allowed. |
| `my_usage(p_days, p_capacity_left)` | user | *(Phase 9)* The caller's use for the Usage page: each of the last `p_days` UTC days (30 by default, 1 to 90), oldest first, with days of no use as zeros. Messages, tokens, web searches, voice seconds and pictures. Also the daily limits from the same functions that enforce them, today's message limit lowered as the free models run low, and the usual one. |
| `switch_model(p_model_id, p_enabled)` | admin | *(Phase 9)* Switches a model off or on for everyone: an upsert into `model_switches` that RLS allows only an administrator². The API refuses first when it would leave no configured model on. |
| `admin_model_stats(p_days)` | admin | *(Phase 9)* Each model's calls over the last `p_days` (7 by default, held to 1 to 30, as long as `model_usage` keeps its raw rows): calls, errors (`error`, `rate_limited`, `timeout`) and the p50 and p95 latency of the calls that answered, busiest first. Runs with its owner's rights inside `private`, after `private.require_admin()`; its public wrapper is invoker. |
| `admin_database_size()` | admin | *(Phase 9)* The database's size in bytes (`pg_database_size`), against the free plan's 500 MB. Built as `admin_model_stats` is. |
| `before_user_created_hook(event)` | Auth | *(Phase 11)* Supabase Auth's before-user-created hook, switched off since 2026-12-25 (sign-up is open): lets an account be created only for an address on `private.signup_invites`, and one the provider says is verified; otherwise 403 with our message. Auth doesn't run it for accounts the operator creates (admin API, dashboard). Only `supabase_auth_admin` may run it. |
| `invite_signup(p_email)` | system | *(Phase 11)* Adds an address to the invite list, lower-cased and trimmed, and returns it; twice changes nothing. Runs with its owner's rights inside `private`; only the secret key may call it. |
| `custom_access_token_hook(event)` | Auth | *(Phase 9)* Supabase Auth's custom access token hook: adds `mfa_enrolled` (a verified factor exists) to every token it issues. Only `supabase_auth_admin` may run it. |
| `forget_memories(owner_id, memory_id?)` | system | *(Phase 5)* Forgets one memory or all of them, and writes the audit log entry (a count, never the text). |
| `rollup_usage()`, `purge_expired_memories()`, `document_cleanup(limit?)`, `agent_cleanup(limit?)`, `keepalive()` | system (cron) | Maintenance done inside Postgres, because cron Workers also get only 10 ms of CPU. *(Phase 6)* `document_cleanup` deletes documents left unfinished for a day and returns the files no document owns, for the Worker to delete (§6, §11). *(Phase 7)* `agent_cleanup` ends runs left behind and deletes runs that ended over 30 days ago (§12). |

**Retrieval functions** (`security invoker`):

| Function | Purpose |
|---|---|
| `hybrid_search_chunks(query_text, query_embedding halfvec?, embedding_model?, document_ids uuid[]?, kb_ids uuid[]?, match_count int default 20, rrf_k int default 60, semantic_weight real default 1, keyword_weight real default 1)` | *(Built in Phase 6.)* Full-text (any of the question's words, in each document's language) and vector (exact cosine) candidate lists, each limited to the caller's ready documents, or those chosen and those in the chosen KBs, fused with **Reciprocal Rank Fusion**. Returns chunk + document metadata for citations, both ranks and the cosine similarity (also for passages found by words alone, so the relevance floor can judge them). Reranking happens afterwards in the Worker. See §11. |
| `match_memories(query halfvec, model text, count int)` | Candidate memories by exact cosine similarity, for a regenerated answer (`begin_turn` returns them for a new message): the nearest, plus the standing ones. The floor and the final scoring (similarity × importance × recency decay × pin boost) are done in testable TypeScript. |
| `get_thread(leaf_id uuid)` | Recursive CTE returning the root→leaf path for the active branch. |
| `search_conversations(p_query text, p_limit int default 20)` | *(Built in Phase 3.)* Sidebar search. It finds titles that contain the typed text (`ILIKE`, served by the trigram index) and messages that contain its words (full text, `websearch_to_tsquery`). Each hit comes back with a snippet of its best-matching message. See §10. |

**Vector index strategy.** User data is filtered by `owner_id` (and KB) *before* similarity ranking. At free-tier scale a user has at most a few thousand chunks, so an **exact** scan over that filtered set is both fast (single-digit ms at 512 dimensions) and has perfect recall. A global HNSW index would rank across *all* users first and filter afterwards, which can silently drop a user's results. We therefore start without HNSW and add it (`halfvec_cosine_ops`, with pgvector iterative scans) only if measurements show per-user scans getting slow. This decision is benchmarked in Phase 12. (pgvector limits for reference: HNSW indexes `halfvec` up to 4,000 dimensions; Supabase ships pgvector ≥ 0.7.0, which introduced `halfvec`.)

## 6. Storage buckets

| Bucket | Access | Path | Limits |
|---|---|---|---|
| `documents` (private) | Storage RLS: `(storage.foldername(name))[1] = auth.uid()::text` | `{owner_id}/{document_id}/original.{ext}`: ids only, so nothing a user typed reaches a path; downloads are given the document's filename | Upload via a **signed upload URL** issued by the Worker after validation: one upload, which can't replace a file, within 2 hours. Before the document is ready, the Worker checks the file's size, type and first bytes against what the browser read. Downloads via signed links valid for a minute. App cap 20 MB per file and **50 MB per person** (platform cap is 50 MB a file; total Storage is 1 GB, shared by all users). |
| `attachments` (private) | same pattern | `{owner_id}/{attachment_id}/image.{png\|jpg\|webp}` | *(Phase 8)* Pictures sent with messages, uploaded the same way: a signed upload URL after `create_attachment` checked the limits; the Worker then reads the file's size, type and dimensions from its own bytes. App caps: 5 MB and 2,048 px a picture (the browser shrinks them to 1,280 px first), 40 a day, 20 not yet sent, **100 MB per person**. Bucket cap 10 MB a file. |

Storage objects are not removed by SQL cascades. The Worker deletes a document's file after `delete_document`, and the hourly `document_cleanup` finds every file no document owns (a failed document's, one whose deletion didn't reach Storage, or one left by a deleted account) and returns it for deleting. `attachment_cleanup` does the same for pictures *(Phase 8)*: it deletes those never sent after a day, and returns them with every file in the bucket that no picture owns.

## 7. Capacity budget (500 MB database)

| Item | Approx. size | Budget |
|---|---|---|
| Chunk (≈ 500 tokens text + tsvector + `halfvec(512)` + overhead) | ~4.3 KB | 300 MB → ~70k chunks total |
| Message (avg) | ~1.2 KB | 100 MB → ~80k messages |
| Memories | ~2 KB | 20 MB → ~10k memories |
| Logs (30-day raw usage, 180-day audit) | — | ≤ 40 MB |
| Supabase system/auth overhead | — | ~40 MB |

Default per-user quotas (configurable, enforced server-side): 25 documents, 3,000 chunks, 50 MB of document files, 50 knowledge bases, 500 memories; and 3,000 chunks indexed per UTC day, a fair share of the free embedding allowance (§11). The admin dashboard shows database size against the 500 MB cap and alerts at 80%.

**Two harder limits sit behind the 500 MB quota:**
- **Disk.** The Free disk is a fixed 2 GB and the database turns **read-only at 95% usage, WAL included**. Bulk operations (re-embedding, large deletes) therefore run in small batches.
- **Backups.** Free has none. A nightly GitHub Actions job runs `supabase db dump` and stores the dump **encrypted** (see SECURITY §9).

## 8. Migrations policy

- Forward-only SQL files `supabase/migrations/<timestamp>_<name>.sql`, generated with the Supabase CLI and reviewed in PRs.
- Backward compatible by default: add columns nullable/with defaults → back-fill → enforce; never rename/drop in the same release that stops using a column.
- Every migration is applied to a local Supabase (Docker) in CI, followed by pgTAP RLS tests, before `supabase db push` to production. Since Phase 2 the same CI job also lints the schema, runs the security advisors and checks that the generated TypeScript types match.
- Seed data (`supabase/seed.sql`): providers — no user data. Models arrive with the router (Phase 4). *(Phase 7)* Tool definitions arrive in a migration generated from the code's tool catalog, which a test keeps in step (§12).

## 9. Phase 2 implementation notes

Decisions made while writing the migrations, beyond what the sections above planned:

- **Only the server writes answers.** Through the Data API a user can insert just two kinds of message: their own `user` message, or an empty `pending` assistant placeholder. The only change they can make is to stop an unfinished answer (`cancelled`). Answer text and every `system` or `tool` message are written by `finalize_turn` with the secret key. Without this, a user could plant fake instructions or answers in their own history and replay them to the model; the prompt builder (Phase 3) also replays only `user` and `assistant` rows.
- **Citations are written by the server** (`finalize_turn`), and a chunk citation must point at the same owner's chunk (composite foreign key). Deleting the document keeps the quote and sets `chunk_id` to null.
- **The server creates document rows for now.** Users can read, rename and delete their documents; creating one waits for the Phase 6 upload pipeline, which validates the file first.
- **`fts_config` is `text`, not `regconfig`:** an allow-listed configuration name, turned into a `regconfig` by `private.text_search_config()` (`simple` when none fits).
- **`profiles.timezone` is shape-checked only** (an IANA-style name of at most 64 characters). Code that formats dates with it falls back to UTC for a zone it doesn't know.
- **Advisor notes at info level are accepted, checked with realistic data in Phase 12:** the foreign keys it lists as unindexed are two-column keys (an id and its owner) whose id column leads an index of its own, which serves their checks, except `model_switches.changed_by` on a table of a few rows; the indexes it lists as unused serve deletes and the hourly clean-up, except the two word indexes (`messages_fts_idx`, `document_chunks_fts_idx`), which the planner skipped for a person's own rows at that size and which stay until the live database's usage counts say otherwise. `supabase/bench/query-plans.sql` repeats the measurement. There are no warnings at warning level or above, and CI fails if one appears.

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

## 11. Phase 6 implementation notes

The document store's migration (`20261212160000_document_store.sql`) made these decisions:

- **Only the server saves documents and passages.** The four functions above take the secret key, like `save_memories`. A user function would let a client write any text or vector into their own passages, past the server's cleaning, its check for instructions and its embeddings. Users still read, rename and delete their documents through the Data API.
- **Limits are reserved when a document starts.** `create_document` takes a per-person lock and counts the passages every unfinished or ready document declared, so two uploads at once can't both take the last places. A failed document gives its passages back. Documents also wait for onboarding (18+ and the terms), as chat does.
- **3,000 passages indexed a day**, adding a document again included (`user_daily_usage.chunks_indexed`): one whole library a day. At the 800-token maximum that is about 370 of the 10,000 daily Workers AI neurons, so one person can't use up the embedding allowance everyone shares. `documents_ingested` counts documents finished.
- **Keyword search matches any of the question's words** (`private.any_words_query`), not all of them as `websearch_to_tsquery` would: a question rarely has all its words in one passage. Passages with more of the words rank first, and the heading path weighs more than the text.
- **One batch at a time per document, each passage embedded once.** Saving a passage again replaces it, so a batch can be retried, but the embedding is made before saving. `claim_document_chunks` therefore runs first: it returns only the passages still missing and claims the document for 30 seconds, and a second batch meanwhile is refused (`document_busy`). Saving the batch, a failed embedding (`release_document_chunks`), failing the document or starting it over ends the claim. So the embeddings a person can cause stay within the passages they may start each day.
- **Files count too: 50 MB per person.** `create_document` adds up the sizes of every unfinished or ready document, as it does their passages. A failed document's file is deleted, so it doesn't count.
- **The upload API's migration** (`20261212170000_document_upload.sql`) adds `delete_document`, `document_cleanup` and the knowledge base cap:
  - `document_cleanup` deletes documents with no progress for a day (no batch moved `updated_at` on), then returns their files and every file over an hour old that no unfinished or ready document owns, up to `limit` (500) at a time. A file the Worker couldn't delete is returned again the next hour. Files younger than an hour are left alone, so the cleanup never races an upload or a restart under way.
  - Knowledge bases are created by users through the Data API, so their cap is a trigger: it takes a per-person lock and refuses the 51st (`knowledge_base_limit_reached`).
- **Exact vector search stays fast at the limit.** Measured with 3,000 passages (25 documents of 120): 5–11 ms per search, words and meaning together. Three choices keep it there: the question becomes a query once per language, not per passage; only the best `match_count` passages are read in full; and vectors (`plain`) and word lists (`main`) stay in the row, so a scan never reads them from TOAST. The first version took 480 ms.
- **Answers from documents** (`20261212180000_document_answers.sql`):
  - A turn with Docs on calls `hybrid_search_chunks` itself, with the user's JWT, beside `begin_turn` (ARCHITECTURE §5.1). `begin_turn` is unchanged, so a send without Docs costs nothing more, and row-level security keeps the search to the user's own passages.
  - `finalize_turn` saves passage citations `{source_type: 'chunk', chunk_id, ordinal, title, quote, verified}`, numbered as in the prompt and checked by the server. Each passage is joined to the owner's `document_chunks`: one deleted while the answer was written, or someone else's, is saved without its link, title or quote, so the answer is still saved (before, the foreign key failed it).
  - `p_private_context` sets `conversations.private_context` and nothing ever clears it. `private.turn_context` returns it, so `begin_turn` and `begin_regenerate` tell the router that the history holds private context (SECURITY §9).
  - `forget_cited_passage` is a `before update of chunk_id` trigger on `message_citations`: when deleting a document clears a citation's `chunk_id`, it clears the quote and the title too. pgTAP checks it for deletion through the server and through the Data API.

## 12. Phase 7 implementation notes

The agent runs' migration (`20261213120000_agent_runs.sql`) made these decisions:

- **Only the Worker writes runs and their steps**, with the secret key, as for documents. A run's owner is the user the Worker verified: `resume_agent_run` finds a run only by its id and that owner, so to anyone else it reads as not found. A user can't approve a call in someone else's run, or in their own through the Data API.
- **One round trip per save.** `agent_checkpoint` saves the run, a batch of up to 50 steps and the answer's text so far together. The Worker saves when a run pauses, when it ends, and every few steps between. A step that ended stays as it ended, so a step can be sent again safely.
- **Users read their runs, but not the state.** Column grants hide `state`, which holds the model's messages so far, with tool results in them. The timeline reads the steps: what each did in a line (`summary`), and the exact action waiting for approval (`action`).
- **A decision is taken once.** Only a run waiting for approval takes one. The step it waits on becomes `running` (with `approved_at`) or `denied` in the same transaction as the run, so a second click, or a second tab, gets `run_not_resumable`.
- **Pausing for the next request (`paused`).** A run that runs short of room in one request (its subrequests or its time) is saved and carried on by the next one, which the browser opens at once. It needs no decision.
- **An answer that stops ends its run.** A trigger on `messages` (`private.end_answer_runs`) ends the run writing an answer when the answer is stopped, closed by a newer turn, or fails. It cancels the call the run waited on, so a stopped answer can't be approved later. It runs as the table owner because users can't write runs.
- **Runs left behind** are ended by the hourly `agent_cleanup`. A run still working after an hour was left by a request that died: it fails. One paused for an hour, or waiting a week for approval, was left by its user: it is cancelled. Either way its answer closes too.
- **Ended runs are deleted after 30 days**, with their steps: the answer keeps its text and citations, but not the timeline of the steps that wrote it. A run's state is dropped as soon as it ends, so only waiting runs hold one.
- **Passages keep their numbers.** `passage_ids` lists the passages a run numbered, in order: `[1]` is the first. `resume_agent_run` returns those that are still the owner's, so a document deleted meanwhile leaves a gap, never a renumbering that would point a citation at the wrong passage.
- **The tool definitions mirror the code.** `packages/core/test/tool-catalog.test.ts` builds the rows from `toolCatalog` and compares them with the newest migration that sets them. When the tools change, the test fails and prints the SQL for a new migration. A tool the code drops keeps its row, for the steps that used it, but is disabled. A call to a name that is no tool is saved with `tool_name` instead of `tool_id`.

The resume migration (`20261213140000_agent_resume.sql`) added what a run's later requests need:

- **A run carries on with the prompt it started with.** Its later requests need the conversation before its answer, the user's settings and the memories its first prompt held. `memory_ids` keeps those memories, best first, from the first checkpoint. `resume_agent_run` returns them with the turn's context (what `begin_turn` returned for the run's answer) in the same round trip. A memory forgotten, replaced or expired meanwhile is left out, and none come back while memory is off. The rest keep the run's order, each with similarity 0, because nothing compares them with the message again.
- **Only through its own conversation.** `resume_agent_run` takes the conversation the request names, and a run in any other reads as not found (`run_not_found`). Turns of a conversation run one at a time, so a run can't carry on beside a newer turn.
- **A memory the user asked for** is saved by `save_memories` with `asked`, after the user approved its exact words. Automatic remembering being off doesn't stop it, since the user asked. Memory being off still does. The tool screens the memory with the usual rules before the user is asked.

## 13. Phase 8 implementation notes

The web tools' migration (`20261214120000_web_tools.sql`) made these decisions:

- **A search is claimed before it is made.** `claim_web_search` adds one to `user_daily_usage.web_searches` in a single statement that also checks the share, so searches started at once can't pass it together. It runs with the secret key, for the owner the Worker verified; users can read their own counts but not change them.
- **The share shrinks with the month's allowance.** `private.web_search_share(capacity_left)` is 15 while at least half of the keyed providers' monthly searches are left against the share of the month left, and shrinks in step below that, to 3 at the least. Without a keyed provider (Wikipedia alone) nothing shrinks it.
- **Web citations need no new columns.** `message_citations` rows with `source_type = 'web'` keep the page's address, title and the quote checked, written by `finalize_turn` as passages' are. Deleting a document never touches them.
- **A run's pages live in its state, not in a table.** A page's id is random and sits in `agent_runs.passage_ids` beside the passages', keeping its number. The page itself (its address, title and the text shown) is in the run's `state`, which users can't read and which is dropped when the run ends. Only what the answer cites is kept, in its citations.
- **The tool definitions** gain `search_web` and `read_web_page`, both `external_read`, from the catalog as before (§12).

The pictures' migration (`20261215120000_image_attachments.sql`) made these decisions:

- **A picture is a row before it is a file.** `create_attachment` checks the person's limits under an advisory lock (40 a day, counted in `user_daily_usage.images_uploaded`; 20 not yet sent; 100 MB in all) and returns the path, made of ids alone, for a signed upload. `finish_attachment` marks it ready with the size and dimensions the Worker read from the file; a file that isn't what it said is deleted with its row instead. All of these take the owner the Worker verified, with the secret key.
- **Sending a picture is part of beginning the turn.** `begin_turn` gained `p_attachment_ids` and calls `private.attach_images` (security definer, for `auth.uid()` only) after it saves the user's message, in the same transaction. Every id must be the caller's, ready, and either not sent yet or sent in this conversation; one count check rejects anything else, duplicates and nulls included, and the turn fails as a whole. At most 4 a message.
- **A sent picture stays with its conversation.** `delete_attachment` refuses one that was sent; it goes when its conversation (or the account) is deleted, by cascade, and the cleanup removes the file.
- **The prompt reads pictures through the thread.** `private.turn_context` gives each thread message an `images` list (id, type, dimensions, in order); the Worker looks those pictures up with the user's own token, so RLS decides again which it may show, and only then reads their files.

The voice migration (`20261215140000_speech.sql`) made these decisions:

- **Speech is counted in seconds, claimed before it is heard.** `claim_speech` adds a recording's length to `user_daily_usage.speech_seconds` in one statement whose `on conflict … where` also checks the 900-second allowance, so recordings sent at once can't pass it together. A recording under 10 seconds counts as 10, as Groq bills it. The length comes from the Worker's own measurement of the file, never from the browser.
- **A claim is given back to its own day.** `claim_speech` returns the UTC day it counted on, and `release_speech` takes it, so a recording that fails just after midnight doesn't take from the new day. It never goes below zero.
- **No audio, and no words, are stored.** Only the seconds are counted; the transcript goes back to the browser and becomes part of a message only if the person sends it.
- Both functions run with the secret key, for the owner the Worker verified (pgTAP: limits, the 10-second floor, a release to the right day, and that users can't call them).
