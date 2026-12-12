# NEXUS AI — Development Status

_Last updated: 2026-12-12_

## Current phase

**Phase 4 — Model provider system: complete** (2026-12-12). Every exit criterion was met, locally and in CI on GitHub (pull request #6, waiting for your approval to merge), and live answers from Groq and Workers AI streamed through the whole app. Gemini and Ollama get their live checks once they're set up. **Next: Phase 5, the memory engine, once you approve it.**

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

**Phase 4 exit criteria** (from the roadmap)

| Criterion | Status |
|---|---|
| Contract tests for each adapter | ✅ locally and in CI (task 2) |
| Simulated 429, 5xx and timeout tests prove fallback and circuit breakers | ✅ locally and in CI (task 4) |
| A quota-exhaustion test | ✅ locally and in CI (task 5) |
| A live smoke test for each configured provider | ✅ Groq and Workers AI, the two configured, passed `pnpm test:live` and `pnpm e2e:live` on 2026-12-12 (task 7). Gemini and Ollama get theirs once they're set up. |

**What I'll need from you,** each with exact steps when we get there:

- **A free Gemini key** from Google AI Studio, in a project with no billing. Linking billing would end its free quota.
- ~~Possibly a Cloudflare sign-in for Workers AI~~: not needed, because your current token works (checked 2026-12-12).
- **Optional:** downloading Qwen 3.5 4B (about 3.3 GB) for Ollama's live check. Ollama itself is already installed and running on this computer (checked 2026-12-12), with only `qwen2.5-coder:3b` downloaded.

**Checked first (both resolved 2026-12-12):**

- **Workers AI in tests:** solved as described in task 2: tests, CI and `pnpm preview` run with Workers AI off and need no Cloudflare login.
- **Model catalogues:** re-checked for task 1 (FREE_TIER_MATRIX's 2026-12-12 log entry).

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

### Phase 4 (2026-12-12)

The task list under "Current phase" has the details and the tests. In short:

- **Database:** three migrations (`model_routing`, `quota`, `model_picker`). They add the model a chat prefers, the fair-share cap that shrinks with the free capacity left, usage records for every model call with daily totals, and the fallback notice saved with each answer ([DATABASE_DESIGN §5](docs/DATABASE_DESIGN.md)).
- **Worker (`apps/api`):** adapters for Gemini, Workers AI and Ollama; the `ModelCoordinator` Durable Object for every model's health and quota; fallback in the turn; the per-user burst limit; the hourly job; and the model list and daily count endpoints.
- **`packages/core`:** the model registry, the router, the circuit breaker and the quota counting.
- **Web (`apps/web`):** the model picker, the fallback notice and the daily usage meter.
- **Tests and tooling:** live checks for each configured provider (`pnpm e2e:live`, `pnpm --filter @nexus/api test:live`), and Workers AI through your Cloudflare token in development.
- **Docs:** ARCHITECTURE (folders as built, §5.1, §7), DATABASE_DESIGN, FREE_TIER_MATRIX (capacity re-counted) and README (more AI providers).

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

- **Phase 3:** when `finalize_turn` reports `assistant_message_not_open`, the Durable Object must treat the answer as already closed (for example, because the user stopped it), not as an error. _Done:_
  - Stop goes through the `TurnRunner`, which saves the answer as stopped itself, so a normal stop never reaches this case.
  - When something else closed the answer first (a chat deleted mid-answer, or a stop written straight to the database), the runner logs `turn_already_closed` as a warning, not an error.
  - The stream then says the answer couldn't be saved, which is true: what it showed wasn't kept.
- **Phase 4:** the quota and limiter objects add Durable Object requests to every turn. The free allowance (100k requests and 13,000 GB-s a day) still covers about 10,000 ten-second turns a day (FREE_TIER_MATRIX §5). Duration runs out first, so keep turns short and don't hold objects open. _So far:_ the `ModelCoordinator` adds 3 to 5 short requests per turn: one read, one reservation per model call (the answer, and a title or summary when one is made), and one report. The usage meter adds one Worker request and one coordinator read after each answer; the model picker, one of each when its menu opens.
- **Phase 9 (accessibility):** scan the sidebar's chat menu and the account menu while open. Radix menus are modal by default, and an open modal menu hides the page from screen readers while its buttons stay focusable (axe: aria-hidden-focus). The model picker is non-modal for this reason.
- **Phase 9 (settings):** the default model (the API already accepts and checks it) and the Gemini opt-in. So far only onboarding sets the opt-in, though it promises "You can change this later". Once settings can, the picker's "you haven't opted in" should link there.
- **Phase 4:** titles from the small model can read clipped; the live check got "Portugal's capital known for". Tune the title prompt and look at a handful of real titles.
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
| Groq | Free account ✅ (no payment method). Your key is in the `GROQ_API_KEY` user variable; `pnpm dev:env` copies it into the git-ignored `apps/api/.dev.vars`, so `pnpm dev` answers with Groq. |
| Ollama | Installed, not running (start it when needed) |
| Hardware | i7-14650HX, 23.7 GB RAM, RTX 5050 Laptop 8 GB VRAM; E: 156 GB free (`node_modules` takes 1.1 GB) |

## Deployment status

Not deployed:
- The spike's two Workers ran on your Cloudflare account on 2026-12-11 and were deleted the same day.
- The code is on GitHub in the **private** repo [himanthroyal-ai/nexus-ai](https://github.com/himanthroyal-ai/nexus-ai). Phase 2 arrived through pull request #4, Phase 3 through pull request #5 (merged 2026-12-12), and Phase 4 arrives through pull request #6. The repo stays private until the project is complete. Making it public later needs your go-ahead and a full secret scan of its history first.

## Account security (2026-12-11)

- **Cloudflare API token:** replaced after it was visible on screen during setup. The new value is in the `CLOUDFLARE_API_TOKEN` user variable and works.
- **Cloudflare Global API Key:** changed. You confirmed this; I can't check it without using the key. Nothing in the project uses it.
- **GitHub CLI:** signed in through the browser. The token is in the Windows credential store, not in any file.
- **GitHub OAuth app "NEXUS AI (local)":** for signing in on this computer only. Its client ID and secret are in Windows user variables, never in a file or the chat. If the secret is ever exposed, generate a new one on GitHub and replace the variable.
- **Groq API key:** in the `GROQ_API_KEY` user variable and the git-ignored `apps/api/.dev.vars`, never in the chat or a committed file. I checked only that it exists and has a Groq key's shape. If it is ever exposed, delete it in the Groq console, create a new one, and run `pnpm dev:env` again.
- **Optional:** rename the workers.dev subdomain (see known issue 6).

## Next recommended task

1. **Merge pull request #6**, once you approve it: `main` is fast-forwarded to the tested commits, as for Phases 2 and 3.
2. **Phase 5 (memory engine)**, once you approve it: embeddings, remembering what matters about you (with your control over it), and using it in answers.
3. **When you're ready:** a free Gemini key (exact steps then), and if you'd like Ollama's live check, the Qwen 3.5 4B download.

Dependabot is up to date: the Tailwind update (#1) is merged, and the major updates of the Node.js types (#2) and TypeScript (#3) are closed and now ignored in `.github/dependabot.yml`.
