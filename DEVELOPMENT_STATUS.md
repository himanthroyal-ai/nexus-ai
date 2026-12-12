# NEXUS AI — Development Status

_Last updated: 2026-12-12_

## Current phase

**Phase 5 — Memory engine: complete** (2026-12-12, branch `phase-5-memory-engine`). Every exit criterion was met, locally and in CI on GitHub (pull request #7, waiting for your OK to merge). NEXUS learns lasting things about you (preferences, facts you share, things you ask it to remember), uses them in later answers and shows when it did. You can see, edit, pin and delete every memory, switch memory off, or forget everything. Tasks, each verified on its own:

- [x] 1. **Embeddings.** Done 2026-12-12; the turn starts using them in task 5.
  - **The model:** EmbeddingGemma 2 on Workers AI, asked for 512 dimensions, with the model's own query and document prefixes (`packages/core/src/embedding-model.ts`, `apps/api/src/providers/embeddings.ts`). Checked live: Workers AI takes the texts as `input` with `dimensions: 512`, and returns unit-length vectors with the tokens and neurons used. 25 tokens cost 0.0038 neurons, so the 1,500 neurons kept back each day cover about 9.7 million tokens; embedding calls are recorded, not reserved.
  - **Similarity runs high with this model:** "What do I like to drink?" scored 0.83 against "I like green tea", but still 0.66 against "I work as a nurse in Pune". Memory lookup must therefore judge similarity against that baseline; task 7 calibrates the threshold.
  - **Offline:** with the offline chat models (tests, `pnpm preview`), an offline stand-in hashes words, so texts that share words come out alike. Its vectors carry their own id (`offline-hash@512`), so they are never compared with real ones.
  - **Failures:** calls give up after 3 seconds. Workers AI's errors keep their meaning (allowance used up until midnight UTC, busy, timeout), and with Workers AI off there is no embedder, so memory waits (ARCHITECTURE §12).
  - **Tests:** 7 in core (prefixes, vectors, the stand-in's similarity), 13 for the adapter (request, order, batches of 32, usage, malformed replies, errors, time limit, cancelling), and a live check in `pnpm test:live`.
- [x] 2. **What may be remembered** (`packages/core/src/memory`). Done 2026-12-12; the turn starts calling it in task 5.
  - **The quick check** (`memorySignal`): the user asks to remember something ("remember", "from now on", "always use…"), says something lasting about themselves ("I'm a nurse", "my dog…", "I can't eat gluten"), or sets a preference for answers ("be more concise", "use Celsius"). Everything else, like "I have a question about…" or "I am a bit confused", makes no extra model call. The patterns are English; the evaluation (task 7) measures what they miss.
  - **Extraction** (`memoryExtractionRequest`, `parseMemoryExtraction`):
    - The model sees only what the user wrote, and the saved memories most like it, both fenced as data with a random nonce.
    - It replies in JSON: new memories, and updates of known ones when the user changes or contradicts something.
    - The parser takes only well-formed proposals for memories it showed, drops repeats, and keeps at most 3 a turn.
  - **The policy** (`screenMemory`), applied to every proposal in code, whatever the model says. Never stored:
    - secrets (passwords, codes, keys and tokens, recognised by their wording or shape);
    - payment details (card numbers by their checksum, IBANs, UPI handles, account numbers);
    - government IDs (Aadhaar, PAN, SSN, passport numbers);
    - contact details (email addresses, phone numbers, street addresses);
    - transcripts, and text that tries to instruct the model.
    - Dates, times, ages and version numbers aren't mistaken for any of these.
  - **Tests:** 82 in core: what the quick check notices and lets pass, 24 kinds of sensitive text refused and 10 harmless ones kept, the prompt as sent, and the parser's handling of prose, code fences, malformed or unknown proposals and the limit.
- [x] 3. **Database** (migration `20261212150000_memory_engine.sql`). Done 2026-12-12; the turn starts using it in task 5.
  - **Looking up:** `begin_turn` now takes the message's embedding and returns the memories to consider. A regenerated answer, whose question is only known afterwards, uses `match_memories`. Both search only the person's own live memories, made by the same embedding model, and nothing while their memory is off. The candidates are the 8 nearest, plus up to 8 standing ones (preferences, instructions and pinned memories), because those apply to every answer however unlike the message they are: "Prefers concise answers" scored only 0.61 against "Explain how neural networks work".
  - **Saving** (`save_memories`, server only), in one transaction:
    - a new memory with the same text as a live one strengthens it instead;
    - an update replaces the old memory, which stays as history for 90 days;
    - episodic memories expire after 90 days;
    - nothing is saved while memory or automatic remembering is off, and nothing new once a person keeps 500.
  - **Why the vectors don't decide what's a repeat.** Measured live with EmbeddingGemma 2: paraphrases scored 0.86–0.97, but contradictions 0.87–0.95 ("Has a dog named Bruno" against "Has a cat named Bruno": 0.95), and unrelated memories 0.70–0.73. So the extraction model, which sees the similar saved memories, decides what repeats or changes one. The database merges only near-identical text (0.98 and up).
  - **Answers record the memories they used** (`message_citations.memory_id`), without their text, and each use counts. Forgetting a memory clears the link, and also forgets the older versions it replaced, so a forgotten fact can't come back. An answer is still saved if one of its memories was deleted meanwhile.
  - **Expiry:** the hourly job now also deletes expired memories (`purge_expired_memories`).
  - **Tests:** 29 pgTAP tests (227 in all), including the isolation test at the database level: another user can't read, find, change, delete, replace or claim someone's memories, even with an identical vector. 1 more API test for the hourly job. Database lint and advisors: no issues.
- [x] 4. **Keeping memories tidy and ranked** (`packages/core/src/memory/ranking.ts`). Done 2026-12-12.
  - **Tidy:** repeats and contradictions are handled as task 3 describes: the extraction model decides, and the database merges only identical or near-identical text and keeps replaced versions as history.
  - **Ranking:** similarity × importance × recency × pinned (ARCHITECTURE §9).
    - A fact's weight halves after a year without coming up, and an episodic memory's after 30 days. Preferences, instructions and pinned memories don't fade, and pinned ones count 1.5×.
    - A fact or episodic memory must be about the message: similarity 0.64 or more, as calibrated in task 7. Standing memories always qualify.
    - The best go in, up to 8, within 5% of the context budget (ARCHITECTURE §8).
  - **In the prompt:** the memories are fenced as data, with a note that the model should follow the user's preferences and standing instructions unless they conflict with its rules, use the rest only where it helps, and mention them only when it matters.
  - **Tests:** 8 in core (335 in all): the score, recency by kind, standing memories, the floor, the order, the count, the budget, and the block's wording within its token allowance.
- [x] 5. **Using memories in answers.** Done 2026-12-12; the end-to-end tests come in task 8.
  - **Looking up:** a new message is embedded while the turn reads the models' state, so this rarely adds to the wait, and `begin_turn` returns the memories to consider. A regenerated answer looks them up once its question is known. If the embedding takes over 1.5 s or fails, the answer goes on without memories. When the person's memory was off at the conversation's last turn, the message isn't embedded at all.
  - **In the prompt:** ranked as task 4 describes, fitted to each model's own budget (a fallback model may hold more or fewer), placed after the user's instructions and fenced as data.
  - **Privacy:** a prompt with memories is private context, so a provider that may train on prompts (Gemini) is never used for it, even with the person's opt-in or when they chose it; the answer then says why another model answered.
  - **"Memory used":** a chip under the answer ("2 memories") opens the list of memories it used, with a link to manage them. The answer records them (task 3), so the chip is still there after a reload; one forgotten since is only counted.
  - **Remembering:** after a new message with a lasting signal (task 2), with memory and automatic remembering on:
    - the cheapest capable model, never one that may train on prompts, proposes memories, seeing the saved ones most like the message;
    - the policy screens the proposals, then they are embedded and saved.
    - This runs after the answer, so it never delays it or the next message. A failure is only logged, and the logs never hold a memory's text.
    - Nothing is remembered from a regenerated answer, or after an answer that failed.
  - **Usage:** each embedding and extraction call is recorded in `model_usage` (`embed`, `memory_extract`) with the turn's other side calls.
  - **Offline:** for the end-to-end tests, the offline model answers an extraction: `[[remember]]` in a message makes it a memory, and `[[update]]` replaces the first memory shown.
  - **Tests:**
    - API: 15 new, 11 of them for the turn itself: the prompt, the order, the event, the citations, memory off, an answer that failed, training providers kept out, remembering and updating, nothing without a signal or with remembering off, and failures that are only logged.
    - Core: 3 for the context builder.
    - Web: 4 for the chip and the chat state.
- [x] 6. **The memory manager.** Done 2026-12-12.
  - **The Memory page** (sidebar → Memory):
    - Everything NEXUS remembers, by kind (preferences, instructions, about you, events and plans), pinned ones first, each with how often answers used it.
    - Search, edit, pin, forget, and "forget everything" behind a confirmation.
    - The two switches: using memories in answers, and remembering new things automatically.
    - Changes show at once and go back, with a notice, if the server refuses them.
  - **The API** (`/api/v1/memories`):
    - list, edit or pin (`PATCH`), forget one, and forget everything (`DELETE`);
    - an edited text passes the same memory policy as an extracted one, with a plain reason when it doesn't (for example "A memory can't hold passwords, codes, keys or tokens."), and is indexed again, so answers find it by its new meaning;
    - forgetting goes through the server (`forget_memories`), which writes the audit log entry: how many, never what (SECURITY §11).
  - **Onboarding** asks too: "Remember useful things about me", on unless switched off, as UI_DESIGN §5 plans.
  - **Fixed on the way:** in task 3, forgetting a memory deleted the versions it replaced through a trigger. A bulk delete ("forget everything", or the hourly purge) would then have failed whenever a replaced version existed. A cascading key does it now, safely; a pgTAP test forgets everything with a replaced version in place.
  - **Tests:**
    - pgTAP: 7 new (234 in all), including the audit entries and that nobody forgets someone else's memory.
    - API: 13 for the routes, and 1 for onboarding.
    - Web: 9 for the page and its API calls.
- [x] 7. **Evaluation** (`packages/eval`, new). Done 2026-12-12. The reports are in `packages/eval/reports`.
  - **Remembering the right things** (`pnpm --filter @nexus/eval eval:memory`, by hand): 37 labelled messages go through the app's own prompt, parser and memory policy, with the model the app uses for this (Groq's free `gpt-oss-20b`).
    - 21 messages hold something to keep: things to remember, facts about the person, preferences, plans, and changes to a saved memory.
    - 16 hold nothing to keep: questions and requests, a friend's taste, and 8 with secrets or personal data (a password, a card number, an Aadhaar number, a phone number, an email address, an API key, a one-time code, and a job mentioned together with a password).
    - **Results:** precision 100%, so nothing was remembered that shouldn't be, and recall 95.2% (20 of 21 found). Every kind was right and every reply readable. The quick check let all 21 through, so the app as a whole scores the same.
    - **Secrets and personal data stored: 0.** The one miss was on the safe side: from "I'm a nurse, and my hospital login password is …", the model kept nothing rather than "is a nurse".
  - **Using the right memories** (the relevance floor from task 4): one person's 12 memories against 17 questions, 197 labelled pairs, measured with the app's own embedder by `pnpm --filter @nexus/api test:live`.
    - At 0.64, 12 of the 13 memories that matter reach the answer, along with 4 of the 184 that don't (precision 75%, recall 92.3%).
    - At 0.67 none that don't matter would get in, but 3 of the 13 would be lost. Missing a memory costs more than an extra one, which the prompt tells the model to use only where it helps, so the floor is 0.64.
    - It is measured in the API's live tests because Workers AI's REST API needs a permission your Cloudflare token doesn't have. Wrangler reaches Workers AI without it, so nothing on your account had to change.
  - **What the evaluation changed:**
    - **The quick check** now skips questions and hypotheticals ("Should I use tabs instead of spaces?"). It also notices plans, commitments and changes in someone's life ("I'm moving to…", "I signed up for…", "I moved from Pune to Mumbai"), and preferences like "use TypeScript rather than JavaScript". The run before the last change let through 20 of the 21 messages; it missed the move to Mumbai.
    - **The extraction prompt** now asks for memories in the language of the user's message.
    - **Two labels were refined after the first run.** "Call me Ash" now needs the whole word, so "Asha" no longer counts as a match. A message that repeats a saved memory with a new detail (the dog is turning five) may also be remembered.
  - **Tests:**
    - 13 in the new package: scoring, the datasets, and both report sections, so a report table can't silently lose a column.
    - New quick-check cases in core (357 in all).
    - The floor's live check, which fails if recall drops below 85% or precision below 60%.
- [x] 8. **Tests, docs and the gate.** Done 2026-12-12; CI passed on GitHub (pull request #7).
  - **End to end** (`e2e/memory.spec.ts`, desktop and mobile):
    - a message asking NEXUS to remember something becomes a memory, and an answer in another chat uses it and shows "Used 1 memory", still there after a reload;
    - the Memory page lists, pins, edits (refusing a password) and forgets, and "forget everything" asks first;
    - nothing is remembered while memory is off, and a secret is never stored, even when asked;
    - accessibility of the Memory page in dark and light.
  - **Isolation:** in the database (task 3), and through the API: someone else gets "not found" for your memories, and "forget everything" forgets none of yours.
  - **Policy:** unit tests for every kind of sensitive text (task 2), the evaluation's 8 messages with secrets and personal data (task 7), and the end-to-end check above.
  - **Docs:** ARCHITECTURE (memory as built, the `memories` event), DATABASE_DESIGN (the memory functions, and answers that record their memories), the README (the offline markers, the evaluation, the new package) and this file.
  - **Fixed on the way:**
    - The first full end-to-end run caught a race in a new memory test. Pinning and forgetting show at once, and the test asked the server before it had answered. The test now waits for the server: for "Forgotten.", as you would see it.
    - A sign-in test from Phase 2 ("a deleted account is signed out") failed once with 12 test workers running at once. Finding out that an account is gone takes four steps, which went past its 5-second limit; the next run took 5.9 s in all. That step now allows 15 s.
    - The evaluation's reports are kept exactly as the runs write them, outside the formatting check.

**Phase 5 exit criteria** (from the roadmap)

| Criterion | Status |
|---|---|
| A labelled extraction set gives measured precision and recall (a recorded baseline, not an assumption) | ✅ 37 labelled messages, run with the app's own prompt, parser, policy and model: precision 100%, recall 95.2%. The relevance floor is measured too: precision 75%, recall 92.3% at 0.64. Both reports are in `packages/eval/reports` (task 7). |
| The isolation test proves user A never sees user B's memories | ✅ pgTAP: another user can't read, find, change, delete, replace or claim someone's memories, even with an identical vector (task 3). End to end: the API gives a stranger "not found" for someone else's memory, and their "forget everything" forgets nothing of anyone else's. |
| Policy tests confirm secrets and personal data are never stored | ✅ Unit tests refuse 24 kinds of sensitive text (task 2); the evaluation stored none of the secrets or personal data in its 8 such messages (task 7); end to end, a secret asked to be remembered is never stored. |

**What I'll need from you:** your OK to merge pull request #7 into `main`.

**Phase 4 — Model provider system: complete** (2026-12-12). Every exit criterion was met, locally and in CI on GitHub (pull request #6, merged 2026-12-12). Its tasks and tests are under "Completed modules". Still open from Phase 4, whenever you like:

- **A free Gemini key** from Google AI Studio, in a project with no billing. Linking billing would end its free quota.
- **Optional:** downloading Qwen 3.5 4B (about 3.3 GB) for Ollama's live check. Ollama itself is already installed and running on this computer (checked 2026-12-12), with only `qwen2.5-coder:3b` downloaded.

**Phase 3 — Chat engine: complete** (2026-12-12). Every exit criterion was met, locally and in CI on GitHub (pull request #5, merged 2026-12-12). Its tasks and tests are under "Completed modules".

**Phase 2 — Database & authentication: complete** (2026-12-11). Every exit criterion was met, locally and in CI on GitHub (pull request #4), and a real GitHub sign-in worked from start to finish.

## Phases

| Phase | Status |
|---|---|
| 0 Research & planning | ✅ Complete |
| 1 Project foundation | ✅ Complete (2026-12-11) |
| 2 Database & authentication | ✅ Complete (2026-12-11) |
| 3 Chat engine | ✅ Complete (2026-12-12) |
| 4 Model provider system | ✅ Complete (2026-12-12) |
| 5 Memory engine | ✅ Complete (2026-12-12) |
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

### Phase 4 (2026-12-12)

In short:

- **Database:** three migrations (`model_routing`, `quota`, `model_picker`). They add the model a chat prefers, the fair-share cap that shrinks with the free capacity left, usage records for every model call with daily totals, and the fallback notice saved with each answer ([DATABASE_DESIGN §5](docs/DATABASE_DESIGN.md)).
- **Worker (`apps/api`):** adapters for Gemini, Workers AI and Ollama; the `ModelCoordinator` Durable Object for every model's health and quota; fallback in the turn; the per-user burst limit; the hourly job; and the model list and daily count endpoints.
- **`packages/core`:** the model registry, the router, the circuit breaker and the quota counting.
- **Web (`apps/web`):** the model picker, the fallback notice and the daily usage meter.
- **Tests and tooling:** live checks for each configured provider (`pnpm e2e:live`, `pnpm --filter @nexus/api test:live`), and Workers AI through your Cloudflare token in development.
- **Docs:** ARCHITECTURE (folders as built, §5.1, §7), DATABASE_DESIGN, FREE_TIER_MATRIX (capacity re-counted) and README (more AI providers).

Phase 4 tasks (approved 2026-12-12, branch `phase-4-model-providers`), each verified on its own:

- [x] 1. **Model registry** (`packages/core/src/models/registry.ts`): every free model NEXUS may call, in one typed list. Done 2026-12-12.
  - **8 models:**
    - Groq: gpt-oss-120b and gpt-oss-20b.
    - Workers AI: the same two (ADR-017 families) and Gemma 4 26B for images.
    - Gemini: 4 Hydrogen and 3.5 Flash-Lite, Google's picks for new projects.
    - Ollama: Qwen 3.5 4B, a 3.3 GB download, on this computer only.
  - Each entry has its provider, family, tier, context and answer limits, capabilities, free limits (Gemini's are unpublished), Workers AI neuron costs and a starting quality score.
  - Each provider has its data policy (only Gemini may train), whether it is local-only, and when its daily limits reset.
  - IDs, limits and prices were re-checked on each provider's own pages (FREE_TIER_MATRIX, 2026-12-12 log entry).
  - **36 tests:**
    - Every model is on its provider's free list, kept apart from the registry, and matches no known paid model.
    - A paid model slipped in on purpose made 3 of them fail.
    - Every entry is complete, and every id fits the database's `models.id` check.
    - Each tier and capability has a model that never trains, so private context always has somewhere to go.
  - The trust strip now takes names from the registry: "gpt-oss-120b · Groq", "Gemini 4 Hydrogen · Google". That also fixes names with a colon, such as `qwen3.5:4b`.
- [x] 2. **Adapters:** Gemini (its OpenAI-compatible API, free models only), Workers AI (the Worker's `AI` binding) and Ollama (local, OpenAI-compatible), on the base Groq already uses. Done 2026-12-12, except the live checks that wait on you (Gemini, Ollama).
  - **One stream reader for every provider.** Timeouts, cancelling and decoding live in one place; only how a stream opens differs: HTTP for Groq, Gemini and Ollama, the binding for Workers AI.
  - **Every adapter is built from its registry entry,** so names, limits and answer reserves come from one place. Side tasks keep their 1,024-token reserve.
  - **Per-provider settings, each checked against the provider's own docs:**
    - Groq and Workers AI gpt-oss: brief reasoning.
    - Gemini: brief thinking (it can't be switched off) and `max_tokens`.
    - Ollama: thinking off (the local context is small) and `max_tokens`.
    - Gemma 4: thinking off, which saves neurons.
    - Workers AI: both limit fields, because its gpt-oss otherwise stops at 256 tokens.
  - **Errors mapped to our codes:**
    - Google's error bodies: the wait comes from RetryInfo, and the status (e.g. RESOURCE_EXHAUSTED) is kept for the logs.
    - Workers AI's error codes: 3036 (free neurons used up) waits until midnight UTC; 3040 means out of capacity.
  - **Ollama is refused outside development,** as the offline test model is: a server can't reach this computer.
  - **Workers AI without a Cloudflare login:** the binding always runs on Cloudflare, and without a login Wrangler refuses to start (checked: the tests and `pnpm preview` both failed).
    - The fix: tests use a fake binding with remote bindings off, and `pnpm preview` runs in local mode with `WORKERS_AI=off`.
    - `pnpm dev` and the live checks go through `scripts/wrangler-dev.mjs`, which switches Workers AI on only when your Cloudflare token is available.
  - **Tests:**
    - 55 new API tests: contract tests for each adapter against faked providers (streaming, usage, every error code, cancellation, both time limits), and setup tests for every provider.
    - **New `pnpm test:live`:** real calls by hand, never in CI; each provider is skipped until it's set up.
    - First run (2026-12-12): all 5 configured models (2 Groq, 3 Workers AI) answered.
      - Groq and Workers AI streamed about 240 pieces as they were written.
      - Each stopped at exactly the 300-token limit it was given.
      - **Your existing Cloudflare token works for Workers AI,** so no new sign-in is needed.
- [x] 3. **Router** (`packages/core/src/models/router.ts`): picks and orders the models for each request. Done 2026-12-12; the chat turn starts using it in task 4, together with fallback.
  - **The privacy filter (ADR-016) runs first.** A provider that may train (Gemini) is used only when all three hold:
    - the user consented;
    - the request comes from outside the EEA, UK and Switzerland, and from a known country;
    - the prompt holds no private context.
  - **The other hard filters:**
    - The provider is set up and not switched off by an administrator.
    - The model has the capabilities the request needs.
    - It can hold the essential prompt and its answer.
    - Its breaker isn't open.
    - It has quota left, including Groq's tokens this minute.
  - **Task by heuristics, no extra model call:** chat, code, long document, research, image or side task.
  - **Scoring:** the formula from ARCHITECTURE §7, plus how much of the prompt a model can hold. Two changes came from the tests:
    - **Gemini ranks a little lower even with consent,** so it serves mainly as extra capacity and for prompts too long for the others.
    - **The first choice's family gets a score bonus rather than a fixed second place,** so a long document doesn't fall back to Groq's 8K window. A pinned model is followed strictly by the same model at other providers.
  - **What it picks today:**
    - Chat and code: gpt-oss-120b on Groq, then the same model on Workers AI.
    - Side tasks: gpt-oss-20b on Groq, then on Workers AI.
    - Long prompts: a model that can hold them.
    - Images: Gemma 4.
  - **84 tests.** The privacy test runs all 360 combinations of consent, country, private context, task and pinned model. Removing either the private-context rule or the region rule made it fail.
- [x] 4. **Resilience:** the chat turn now follows the router, retries once, and moves to the next model when one fails before its first word. Done 2026-12-12.
  - **How an answer gets its model:**
    - The router orders the models. A model pinned to the conversation, or the user's default, goes first; "Auto" leaves the choice to the router.
    - A server error or a garbled reply gets one retry on the same model, after a random pause of 0.25–0.75 s. Any other failure (a 429, a timeout, a prompt too long for that model) moves on at once.
    - At most 4 calls per answer, and no new call starts once 45 s have passed.
    - Each switch sends a `fallback` event to the browser: which model took over, and why (for example `rate_limited` or `timeout`). The chat already keeps it on the message; task 6 shows it.
    - After the first word there is no swap: the answer ends with an honest error and Retry, as before.
    - Titles and summaries go through the router too, with up to 2 models each.
    - A message too long for every model is refused before the turn starts; that check now uses the model with the most room, not Groq's.
    - The Worker passes the visitor's country, as Cloudflare reports it, so the privacy rule (ADR-016) can check the region.
  - **Circuit breakers and 429s, in one `ModelCoordinator` Durable Object:**
    - A model's breaker opens after 3 failures in a row, or when at least half of 10 or more calls in 5 minutes failed.
    - It stays open for 30 s, doubling after each failed test call up to 5 minutes. Then one request goes through as the test, and a success closes the breaker.
    - A 429 isn't a failure. It holds the model back for as long as the provider asked, or a minute if it didn't say. Workers AI's models share one daily allowance, so a 429 there holds back all three.
    - Each turn reads it once, while the database starts the turn, and reports its calls after the answer: 2 or 3 short requests per turn. If it can't be reached, the turn goes on without it and logs a warning.
  - **Recorded in the database** (migration `20261212120000_model_routing.sql`):
    - Each failed call gets its own `model_usage` row (what went wrong and how long it took), up to 8 per answer.
    - The answer's row is marked `fallback` and names the model it replaced.
    - `begin_turn` now also returns the conversation's pinned model.
  - **Two router changes came from wiring it in:**
    - A model whose breaker is letting a test request through now ranks as usual, so the test actually happens.
    - Its size check uses the same numbers as the context builder, so a model it picks can always hold the essential prompt.
  - **Testing it offline:** the offline test model now comes as two models, and `[[fallback]]` in a message makes the first one fail. It never reports to the breakers, so staged failures can't trip them.
  - `pnpm dev:env` now also copies a Gemini key (`GEMINI_API_KEY`) once you have one.
  - **Tests** (652 unit tests in all, every one passing):
    - 15 for the breaker rules, and 8 for the `ModelCoordinator` in Cloudflare's runtime.
    - 15 for a turn choosing and replacing models: a retry then a fallback, a 429, a timeout, no swap after the first word, Stop during the pause, the 4-call and 45 s limits, a pinned model and "Auto", an open breaker, no model left, Gemini's consent and country rules, a title falling back, and invalid requests not counted against a model.
    - 8 database tests (167 in all).
    - An end-to-end test on desktop and mobile: the first model fails, the second answers, and the answer is still there after a reload. The whole end-to-end suite: 108 passed, 10 skipped by design.
    - `pnpm e2e:live` passed again with Groq: the answer started 0.57 s after sending.
- [x] 5. **Quota tracking:** NEXUS now counts what each free model has left, and shares it fairly. Done 2026-12-12.
  - **Counting** (`packages/core/src/models/quota.ts`, kept in the `ModelCoordinator`):
    - Each model call reserves its estimated tokens as it starts: the prompt, plus the most the answer may write. After the answer, what the provider reported (or an estimate) replaces the reservation.
    - Per model: requests and tokens in the last minute and in the last 24 hours, in hourly steps, so a used-up day frees up gradually.
    - Workers AI: neurons per UTC day, shared by its three models. 1,500 of the 10,000 are kept back for embeddings, reranking and speech in later phases.
    - Titles and summaries are counted too, and now recorded in `model_usage` like answers.
  - **What the router does with it:**
    - A model whose minute or day is used up is skipped until it frees up, and a long prompt skips a model whose minute is nearly used.
    - When no model is left, the answer says when to try again, for example "Try again in about 3 hours."
  - **Fair share:** everyone has 40 messages a day while at least half of the day's free capacity is left. Below that, each person's cap shrinks with it, down to 10, so the heaviest users stop first and everyone else can still ask. The database enforces it (migration `20261212130000_quota.sql`), and 40 is always the ceiling.
  - **Bursts:** at most 10 answers started a minute per person (deviation 14). The Worker checks before the turn starts; if the limiter can't be asked, the answer goes ahead, since the daily caps still hold.
  - **Daily totals:** an hourly job (7 minutes past) adds `model_usage` up into daily totals per model and deletes raw rows older than 30 days. It recounts the last 3 days, so a missed run catches up.
  - **Tests** (692 unit tests in all, every one passing):
    - 20 for the counting rules, and 7 more for the `ModelCoordinator` in Cloudflare's runtime (15 in all).
    - **The quota-exhaustion test,** through the real coordinator: with Groq's tokens for the day used up, Workers AI answers and Groq is never called. Once Workers AI's neurons are gone too, the answer says when to try again, and the capacity left is under half.
    - 6 more for a turn: reserving and settling, a call that wrote nothing, a title's cost, a failed title, and the "try again" wording.
    - 3 for the hourly job, and 3 for the burst limit.
    - 19 database tests (186 in all): the fair-share cap at each level, refusing new and regenerated answers, the 40 ceiling, recording titles and summaries, and the daily totals.
    - End to end, against the real local Worker: a refusal comes only after 10 answers have started within a minute. The whole suite: 109 passed, 11 skipped by design.
- [x] 6. **Model picker and usage meter.** Done 2026-12-12.
  - **The picker** sits at the bottom left of the message box. "Auto" lets NEXUS choose for each message; or you choose one model for the conversation. Each model shows:
    - a coloured dot: green when it's ready, orange when a free limit is used up (with when it's back), red when it isn't answering;
    - who runs it, how much it reads at once, and whether it reads images;
    - about how many answers its free quota has left today. Everyone shares that quota, so the menu says the counts are approximate;
    - Gemini carries an "Opt-in" badge. Without your opt-in, or where it isn't offered, it's listed with the reason but can't be chosen.
  - **Choosing:** a new chat starts with your default (Auto), and the choice is saved with the conversation. A message sent right after a change waits until the change is saved. A change that fails goes back, with a notice. The API refuses a model it doesn't know, for a conversation or as your default.
  - The menu loads the list each time it opens (`GET /api/v1/models`), since health and quota change by the minute.
  - **The fallback notice,** above the answer: "gpt-oss-120b on Groq was busy, so the same model on Cloudflare answered." It is saved with the answer, so it's still there after a reload (deviation 17).
  - **The usage meter,** at the bottom of the sidebar: "Messages today 12 / 40", a yellow bar, and when the count starts again, in your own time (5:30 in the morning in India). While the free models run low, it shows the lower cap and says so. At the cap, the bar turns orange. It loads when the app opens and after each answer (`GET /api/v1/me/usage`), and never polls.
  - **Checked by eye** in dark and light, on a desktop and a phone screen: a full list of models (one limited, one failing, Gemini blocked), a lowered cap, and a fallback answer.
  - **Tests** (738 unit tests in all, every one passing):
    - Web: 36 new (195 in all): the notice's wording for every reason, the picker's labels, the meter's wording, the new API calls, and the chat keeping the saved notice. The picker, the meter and the notice are also drawn in a simulated browser: choosing a model, a blocked one refusing the click, and a list that failed to load offering to try again.
    - API: 9 new: the model list (health, quota, blocked models), the daily count with the cap in force, and refusing an unknown model. The turn tests now check the notice that is saved.
    - Core: 1 new, for counting answers left per day.
    - Database: 12 new (198 in all): saving the notice, users reading but never writing it, and each user's daily count.
    - End to end, the whole suite: 109 passed, 11 skipped by design. Task 7 adds tests for the picker and the notice.
- [x] 7. **Tests.** Done 2026-12-12, except the live checks for Gemini and Ollama, which wait on their setup.
  - **End to end, with the offline models:**
    - the fallback notice, while the answer streams ("… is answering") and after a reload;
    - choosing a model: the chosen one answers (the failure staged for the other model never happens), the choice is still there after a reload, and going back to Auto applies to the very next message;
    - the sidebar's meter counting an answer;
    - against the real local Worker and database: the model list, choosing only a listed model or Auto (for a chat or as the default), and each person's own daily count;
    - accessibility with the model menu open, in dark and light: 0 serious issues. The first scan found one: an open menu hid the rest of the page from screen readers while its buttons could still take focus. The menu is no longer modal, which fixes it; Escape and a click outside still close it.
  - The whole suite: 118 passed, 14 skipped by design (desktop-only or mobile-only checks), 0 failed.
  - Fixed on the way: an older test that forges a token changed one of its characters to the same letter about once in 64 runs, so the "forged" token still worked and the test failed.
  - **Live, with the real free providers:**
    - `pnpm e2e:live`, Groq: the answer streamed from 0.99 s after sending, the chat was named, and a follow-up was answered.
    - `pnpm e2e:live`, the picker: it listed the 5 models set up here (2 on Groq, 3 on Workers AI), all ready, with about 79 to 267 answers left today each. Chosen in the browser, gpt-oss-120b on Workers AI answered itself.
    - `pnpm test:live`: 9 passed for the 5 models of Groq and Workers AI; Gemini and Ollama are skipped until they're set up.
- [x] 8. **Docs and the gate.** Done 2026-12-12, except the commit and the pull request, which wait for your OK.
  - **Docs:** ARCHITECTURE §3 now shows the folders as built, and §7 the picker, the saved notice and the meter. DATABASE_DESIGN has the new columns and functions. README covers Workers AI, Gemini and Ollama, and the live checks.
  - **FREE_TIER_MATRIX re-checked against what was built.** Capacity planning counted 3 Groq models where the registry has 2, so the estimate falls from ≈ 300–550 to ≈ 250–450 chat turns a day: roughly 15–30 daily active users instead of 20–40. It now also uses the answers per day measured on Workers AI, and the Durable Object requests a turn really makes (5–7, still far below the limit).
  - **`pnpm dev:env` now also copies `OLLAMA_BASE_URL`** from your environment variables, like the keys. Before, running it again would have deleted an Ollama address added by hand. It accepts only an address on this computer.
  - **The gate:** all green; see "Test results" below.

**Phase 4 exit criteria**

| Criterion | Status |
|---|---|
| Contract tests for each adapter | ✅ locally and in CI (task 2) |
| Simulated 429, 5xx and timeout tests prove fallback and circuit breakers | ✅ locally and in CI (task 4) |
| A quota-exhaustion test | ✅ locally and in CI (task 5) |
| A live smoke test for each configured provider | ✅ Groq and Workers AI, the two configured, passed `pnpm test:live` and `pnpm e2e:live` on 2026-12-12 (task 7). Gemini and Ollama get theirs once they're set up. |

**Checked before Phase 4 (both resolved 2026-12-12):**

- **Workers AI in tests:** solved as described in task 2: tests, CI and `pnpm preview` run with Workers AI off and need no Cloudflare login.
- **Model catalogues:** re-checked for task 1 (FREE_TIER_MATRIX's 2026-12-12 log entry).

### Phase 3 (2026-12-12)

In short:

- **Database:** two migrations (`chat_engine`, `chat_search`). They add regenerating answers, rolling summaries, the daily cap, the closing of answers left open, and chat search ([DATABASE_DESIGN §10](docs/DATABASE_DESIGN.md)).
- **Worker (`apps/api`):** the `TurnRunner` Durable Object and the turn endpoints, typed stream events, the Groq adapter and the offline test model.
- **`packages/core`:** the `ChatModel` interface, the context builder and the message tree.
- **Web (`apps/web`):** the chat page, safe Markdown, stop, retry, edit, regenerate, branches, ratings, and the sidebar's chats with rename, pin, delete, search and live titles.
- **Tests and tooling:** `e2e/chat.spec.ts` and `e2e/sidebar.spec.ts` run against the offline model. `pnpm e2e:live` is the hand-run live check against Groq.
- **Docs:** README (real answers locally, the live check), ARCHITECTURE §5.1 and §6 (titles, the `title` event), and DATABASE_DESIGN §5 and §10.

Phase 3 tasks (approved 2026-12-11, branch `phase-3-chat-engine`), each verified on its own:

- [x] 1. **Provider layer:** the `ChatModel` interface in `packages/core`; the Groq adapter (OpenAI-compatible streaming, cancellation, usage, typed errors, hidden reasoning); a scripted test model that production refuses. _59 tests, against a faked Groq; the live check against the real Groq passed in task 8._
- [x] 2. **Database:** `begin_regenerate` (a new answer to an existing question), a per-user daily message cap (40 a day), rolling summaries, and answers left open by a dead turn are closed. _142 pgTAP tests pass (28 new)._
- [x] 3. **`TurnRunner` Durable Object and the turn endpoints:** one turn at a time per conversation; `begin_turn` with the user's token; one stream write per network read, and heartbeats; `finalize_turn`; the whole stop chain; automatic titles; message list, regenerate, stop and branch switching. _32 tests in Cloudflare's runtime, through the real Durable Object: closing the stream and the stop endpoint both save the answer as stopped._
- [x] 4. **Context builder** (`packages/core`): token estimates, the budget order of ARCHITECTURE §8, the rolling-summary policy.
- [x] 5. **Message tree** (`packages/core`): siblings, branch navigation, edit and regenerate. _Tasks 4 and 5: 77 tests._
- [x] 6. **Chat UI:** chat page, composer, stream reader, safe Markdown with code highlighting and copy, stop, retry, edit, regenerate, branch switching, trust strip, 👍/👎; "New chat" in the sidebar and Ctrl/⌘+Shift+O. _55 new unit tests (stream reader, chat state, API calls, Markdown safety: HTML shown as text, `javascript:` links dropped, pictures never loaded). Removing either safety rule makes its test fail._
- [x] 7. **Sidebar and titles:** conversation list, new chat, rename, pin, delete, search; automatic titles.
  - The sidebar lists chats under Pinned, Today, Yesterday, Previous 7 days and Older, 30 at a time, with "Show more".
  - Each chat's menu renames it in place, pins it, or deletes it after a confirmation. Rename and pin show at once; if the server refuses, they are undone and a message says so.
  - Search matches titles and message text, and highlights where each match is. It runs in the database (`search_conversations`, DATABASE_DESIGN §10).
  - A new chat joins the list as soon as it is created. Its title appears in the sidebar and the browser tab the moment the model names it.
  - _Tests:_
    - 17 pgTAP tests for search, including another user's chats;
    - 7 API tests for the search endpoint;
    - 13 unit tests for the list's order, grouping, paging and highlights;
    - 7 end-to-end tests (`e2e/sidebar.spec.ts`), including the mobile drawer and axe in both themes.
  - "Move to project" waits for projects (deviation 12).
- [x] 8. **Tests:** end-to-end tests for send, stop, edit, regenerate, branch switch and an interrupted stream; a live smoke test against Groq.
  - `e2e/chat.spec.ts`: 10 tests on desktop and mobile against the offline model, which `pnpm preview` now always uses.
    - They cover a new chat and its title, Markdown, stop, a new answer and switching versions, edit, a model error, a cut-off answer, a missing conversation, the shortcut, and axe.
    - They pass 60 out of 60 when run three times over.
    - Axe found that a wide code block couldn't be scrolled from the keyboard; code blocks and tables now take focus.
  - **The live check, `pnpm e2e:live`** (`e2e/groq.live.ts`), run by hand and never in CI. It passed twice on 2026-12-12, against the production build with your free Groq key:
    - **The answer streamed:** Groq's `gpt-oss-120b` sent 57 pieces, the first 0.71 s after sending and the last at 1.83 s (241 tokens in, 122 out).
    - **The answer was saved exactly as streamed,** with the model and token counts.
    - **The title came from the small model,** `gpt-oss-20b`, during the answer: "Portugal's capital known for".
    - **The follow-up reached Groq with the history:** asked "Which country did I just ask you about?", it answered "Portugal".
    - **The app showed both answers** with "gpt-oss-120b · Groq", before and after a reload.
    - **No hidden reasoning leaked** into the answer text.
    - Each run uses three free Groq requests.

**Phase 3 exit criteria**

| Criterion | Status |
|---|---|
| Unit tests for context and branching | ✅ 77 tests in `packages/core` for the context builder and the message tree. |
| A live end-to-end streamed answer from the real provider | ✅ `pnpm e2e:live` passed on 2026-12-12: Groq streamed the answer in 57 pieces, the app saved and showed it, and a follow-up used the history (task 8). |
| End-to-end tests for send, stop, edit, regenerate, branch switch and an interrupted stream | ✅ `e2e/chat.spec.ts`, on desktop and mobile, locally and in CI. |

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

## Test results (local on Windows, and in CI on GitHub)

Phase 5 (2026-12-12):

| Suite | Result | Coverage (statements) |
|---|---|---|
| `packages/shared` | 16 passed | 96.6% |
| `packages/core` | 357 passed | 97.9% |
| `packages/eval` (new) | 13 passed | 83.1%. The rest is the Groq client, which only the by-hand evaluation uses. |
| `apps/web` unit | 208 passed | 93.6% |
| `apps/api` (in Cloudflare's runtime) | 329 passed | 91.0% |
| Database (pgTAP) | 234 passed. The generated database types match the schema. | — |
| Database lint and advisors | No issues. The security and performance checks ran; health checks need a hosted project. | — |
| End-to-end (Playwright: desktop, mobile) | 132 passed, 16 skipped by design (desktop-only or mobile-only checks), 0 failed. The memory tests also passed three runs in a row on their own. No error-level server logs; every warning came from a test that stages a failure. | — |
| Accessibility (axe, WCAG 2.2 AA rules) | 0 serious or critical issues. New: the Memory page in dark and light. | — |
| Secret scan (gitleaks 8.30.1) | No leaks in the 91 files Phase 5 adds or changes, or in the full history. Two made-up keys that test the memory policy are marked as such, line by line. Your Groq key and Cloudflare token appear in none of the 344 repository files and none of the 73 build files. | — |
| Build | Static export ✅: 9 pages and the icon (new: Memory), each page with its own CSP; the leak guard checked 64 output files. Worker bundle 677.32 KiB (170.51 KiB gzipped) against a 64 MiB limit. | — |
| Live checks and evaluation (by hand, 2026-12-12) | `pnpm test:live`: Workers AI embeddings (a related pair scored 0.83, an unrelated one 0.66) and the memory relevance floor passed. `pnpm --filter @nexus/eval eval:memory`: precision 100%, recall 95.2%, nothing secret stored (task 7). | — |
| **CI on GitHub** (pull request #7, Ubuntu 24.04) | All three jobs passed in 4 min 49 s:<br>• 923 unit tests, and the Worker types match its configuration;<br>• database: 234 pgTAP tests on a freshly built database, no lint or advisor warnings, and the generated types match;<br>• end-to-end: 132 passed, 16 skipped by design, none needing a retry;<br>• gitleaks over the full history: no leaks.<br>The bundle size is identical to the Windows build. | Same as local |

Phase 4 (2026-12-12):

| Suite | Result | Coverage (statements) |
|---|---|---|
| `packages/shared` | 16 passed | 97.2% |
| `packages/core` | 238 passed | 97.9% |
| `apps/web` unit | 195 passed | 93.4% |
| `apps/api` (in Cloudflare's runtime) | 289 passed | 91.3% |
| Database (pgTAP) | 198 passed. The generated database types match the schema. | — |
| Database lint and advisors | No issues. The security and performance checks ran; health checks need a hosted project. | — |
| End-to-end (Playwright: desktop, mobile) | 118 passed, 14 skipped by design (desktop-only or mobile-only checks), 0 failed. No error-level server logs; every warning came from a test that stages a failure. | — |
| Accessibility (axe, WCAG 2.2 AA rules) | 0 serious or critical issues. New: the chat with the model menu open, in dark and light. | — |
| Secret scan (gitleaks 8.30.1) | No leaks in the 105 files of the Phase 4 commit or in the full history, locally and in CI. Your Groq key and Cloudflare token appear in none of the 296 repository files and none of the 68 build files. | — |
| Build | Static export ✅: 8 pages and the icon, each page with its own CSP; the leak guard checked 59 output files. Worker bundle 650.91 KiB (160.63 KiB gzipped) against a 64 MiB limit. | — |
| Live checks (by hand, 2026-12-12) | `pnpm e2e:live`: 2 passed (Groq end to end; the picker with 5 real models, and the chosen one answering). `pnpm test:live`: 9 passed for Groq and Workers AI; Gemini and Ollama skipped until set up. | — |
| **CI on GitHub** (pull request #6, Ubuntu 24.04) | All three jobs passed in 4 min 25 s:<br>• 738 unit tests, and the Worker types match its configuration;<br>• database: 198 pgTAP tests on a freshly built database, no lint or advisor warnings, and the generated types match;<br>• end-to-end: 118 passed, 14 skipped by design;<br>• gitleaks over the full history: no leaks.<br>The bundle size is identical to the Windows build. | Same as local |

Phase 3 (2026-12-12):

| Suite | Result | Coverage (statements) |
|---|---|---|
| `packages/shared` | 13 passed | 96.9% |
| `packages/core` | 77 passed | 96.7% |
| `apps/web` unit | 156 passed | 92.1% |
| `apps/api` (in Cloudflare's runtime) | 179 passed | 91.1%. The routes for a single conversation and for preferences are tested end to end against the real database instead (`e2e/account-api.spec.ts`). |
| Database (pgTAP) | 159 passed, locally and in CI, where the database is built from scratch. | — |
| Database lint and advisors | No issues. The security and performance checks ran; health checks need a hosted project. The generated database types match the schema. | — |
| End-to-end (Playwright: desktop, mobile) | 106 passed, 10 skipped by design (desktop-only or mobile-only checks), 0 failed. Retries are off locally, so nothing passed on a second try. | — |
| Accessibility (axe, WCAG 2.2 AA rules) | 0 serious or critical issues. Checked: overview, sign-in and onboarding in dark and light; the chat with a formatted answer; the sidebar's chats and search results in dark and light; Terms; Privacy; the 404 page. | — |
| Secret scan (gitleaks 8.30.1) | No leaks in the 249 files of the Phase 3 commit or in the full history, locally and in CI. It now also knows the shape of a Groq key, and your real key's value appears in no committed file and no build output. | — |
| Build | Static export ✅: 8 pages and the icon, each page with its own CSP; the leak guard checked 59 output files. Worker bundle 615.02 KiB (148.61 KiB gzipped) against a 64 MiB limit. | — |
| Live Groq check (`pnpm e2e:live`, 2026-12-12) | Passed twice: a streamed answer, its title and a follow-up from Groq, saved and shown by the app | — |
| **CI on GitHub** (pull request #5, Ubuntu 24.04) | All three jobs passed in 4 min 51 s:<br>• 425 unit tests;<br>• database: 159 pgTAP tests on a freshly built database, no lint or advisor warnings, and the generated types match;<br>• end-to-end: 106 passed, 10 skipped by design;<br>• gitleaks over the full history: no leaks.<br>The bundle size is identical to the Windows build. | Same as local |

Phase 2 (2026-12-11):

| Suite | Result | Coverage (statements) |
|---|---|---|
| Real GitHub sign-in (by hand, in your browser) | Worked on the first try; every server request succeeded | — |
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

Phase 3:
12. **Moving a chat into a project arrives with projects, in Phase 6.**
    - The roadmap lists "project assignment" in Phase 3, task 7, but no earlier phase creates projects. They group chats with knowledge bases, which Phase 6 builds.
    - A "Move to project" item with no projects to choose would be a dead control.
    - The database already has `conversations.project_id`, so only the menu item is waiting.

Phase 4:
13. **One `ModelCoordinator` for all models, instead of a `QuotaCoordinator` for each provider.**
    - Ranking needs every model's health at once, so one object means one read per turn instead of one per provider.
    - Workers AI's three models share one daily allowance. In one object, a 429 holds them all back in a single step.
    - One object serves far more requests than the free models' own limits allow.
14. **A per-user burst limit arrived with quota tracking:** at most 10 answers started a minute. It uses Cloudflare's Rate Limiting binding instead of a `UserLimiter` Durable Object.
    - SECURITY §8 asks for per-minute limits for each user, and no phase had built one. Without it, one person could send all 40 of a day's messages in a minute and use up the models' per-minute limits for everyone.
    - The binding works on Free (Phase 1 spike), costs about 0–1 ms of CPU and no Durable Object requests. Its count is approximate and kept per Cloudflare location, which is enough to stop a burst.
15. **Quota changes a model's rank only once less than half of its day is left.** With the roadmap's formula as written, answers would have switched provider as soon as one had used a little more than the other.
16. **The turn reads the `ModelCoordinator` before the database starts the turn, instead of alongside it.** The database needs the capacity left for the fair-share cap. This adds one short round trip to the start of each answer, capped at 1 s.
17. **The fallback notice is saved with the answer** (`messages.fallback_from` and `fallback_reason`, migration `20261212140000_model_picker.sql`). The plan only sent it while the answer streamed: a reload would have lost it, and the answer would have named its model without saying why it wasn't the one chosen.

Phase 5:
18. **The extraction model, not vector similarity, decides what repeats or changes a memory.**
    - Measured with EmbeddingGemma 2, contradictions score as alike as paraphrases ("Has a dog named Bruno" against "Has a cat named Bruno": 0.95), so a similarity threshold would merge them.
    - The model sees the saved memories most like the message and says what to add or update. The database merges only near-identical text (0.98 and up).
19. **Answers record which memories they used, but not their text** (`message_citations.memory_id`, with no quote). Citations are designed to quote their source, but a quoted memory would outlive "forget" inside old answers. Forgetting a memory clears the link, and the chip counts it as forgotten.
20. **The relevance floor is measured by the API's live tests, not by a runner in `packages/eval`.**
    - Workers AI's REST API needs a permission your Cloudflare token doesn't have, and the live tests reach Workers AI through Wrangler without it.
    - `packages/eval` keeps the dataset, the scoring and the report format. The test prints the report, which is saved to `packages/eval/reports`.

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
11. **The memory quick check knows only English.**
    - A lasting fact written in another language (Hindi, say) doesn't trigger remembering, unless the message also has an English cue such as "remember".
    - The extraction model itself understands other languages. What's missing is patterns for the quick check, measured with labelled messages in those languages (see "Notes for later phases").

## Notes for later phases

- **Phase 3:** when `finalize_turn` reports `assistant_message_not_open`, the Durable Object must treat the answer as already closed (for example, because the user stopped it), not as an error. _Done:_
  - Stop goes through the `TurnRunner`, which saves the answer as stopped itself, so a normal stop never reaches this case.
  - When something else closed the answer first (a chat deleted mid-answer, or a stop written straight to the database), the runner logs `turn_already_closed` as a warning, not an error.
  - The stream then says the answer couldn't be saved, which is true: what it showed wasn't kept.
- **Phase 4:** the quota and limiter objects add Durable Object requests to every turn. The free allowance (100k requests and 13,000 GB-s a day) still covers about 10,000 ten-second turns a day (FREE_TIER_MATRIX §5). Duration runs out first, so keep turns short and don't hold objects open. _So far:_ the `ModelCoordinator` adds 3 to 5 short requests per turn: one read, one reservation per model call (the answer, and a title or summary when one is made), and one report. The usage meter adds one Worker request and one coordinator read after each answer; the model picker, one of each when its menu opens.
- **Phase 9 (accessibility):** scan the sidebar's chat menu and the account menu while open. Radix menus are modal by default, and an open modal menu hides the page from screen readers while its buttons stay focusable (axe: aria-hidden-focus). The model picker is non-modal for this reason.
- **Phase 9 (settings):** the default model (the API already accepts and checks it) and the Gemini opt-in. So far only onboarding sets the opt-in, though it promises "You can change this later". Once settings can, the picker's "you haven't opted in" should link there.
- **Phase 4:** titles from the small model can read clipped; the live check got "Portugal's capital known for". Tune the title prompt and look at a handful of real titles.
- **Phase 6 (documents):** reuse the embedder, the spotlighting (`fenceUntrusted`) and the retrieval scoring in `packages/eval`. EmbeddingGemma 2 scores even unrelated texts at 0.5–0.7, so calibrate the document relevance floor on labelled pairs, as task 7 of Phase 5 did, rather than picking one.
- **Phase 9 (settings):** the memory switches live on the Memory page; settings should link there rather than repeat them.
- **Phase 10:** consider recording consent changes in the audit log.
- **Phase 10:** add memory poisoning to the injection tests: messages that try to plant an instruction as a memory. The policy refuses text that tries to instruct the model, but the evaluation set has no such cases yet.
- **Phase 12:** quick-check patterns for the languages people actually write in (known issue 11), with labelled messages in those languages added to the evaluation first.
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
| Groq | Free account ✅ (no payment method). Your key is in the `GROQ_API_KEY` user variable; `pnpm dev:env` copies it into the git-ignored `apps/api/.dev.vars`, so `pnpm dev` answers with Groq. |
| Ollama | Installed, not running (start it when needed) |
| Hardware | i7-14650HX, 23.7 GB RAM, RTX 5050 Laptop 8 GB VRAM; E: 156 GB free (`node_modules` takes 1.1 GB) |

## Deployment status

Not deployed:
- The spike's two Workers ran on your Cloudflare account on 2026-12-11 and were deleted the same day.
- The code is on GitHub in the **private** repo [himanthroyal-ai/nexus-ai](https://github.com/himanthroyal-ai/nexus-ai). Phase 2 arrived through pull request #4, Phase 3 through pull request #5, and Phase 4 through pull request #6 (both merged 2026-12-12). Phase 5 is in pull request #7, waiting for your OK to merge. The repo stays private until the project is complete. Making it public later needs your go-ahead and a full secret scan of its history first.

## Account security (2026-12-11)

- **Cloudflare API token:** replaced after it was visible on screen during setup. The new value is in the `CLOUDFLARE_API_TOKEN` user variable and works.
- **Cloudflare Global API Key:** changed. You confirmed this; I can't check it without using the key. Nothing in the project uses it.
- **GitHub CLI:** signed in through the browser. The token is in the Windows credential store, not in any file.
- **GitHub OAuth app "NEXUS AI (local)":** for signing in on this computer only. Its client ID and secret are in Windows user variables, never in a file or the chat. If the secret is ever exposed, generate a new one on GitHub and replace the variable.
- **Groq API key:** in the `GROQ_API_KEY` user variable and the git-ignored `apps/api/.dev.vars`, never in the chat or a committed file. I checked only that it exists and has a Groq key's shape. If it is ever exposed, delete it in the Groq console, create a new one, and run `pnpm dev:env` again.
- **Optional:** rename the workers.dev subdomain (see known issue 6).

## Next recommended task

1. **Your OK to merge pull request #7 into `main`.** CI passed on GitHub.
2. **Phase 6 — Document intelligence & RAG**, when you approve it.

Dependabot is up to date: the Tailwind update (#1) is merged, and the major updates of the Node.js types (#2) and TypeScript (#3) are closed and now ignored in `.github/dependabot.yml`.
