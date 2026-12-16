# NEXUS AI — Test Report (Phase 10)

What was tested in Phase 10 (2026-12-15 and 2026-12-16), what it found, what was fixed, and what is still open. It covers the security test plan (docs/SECURITY.md §15), OWASP ASVS 5.0 Level 1 (docs/ASVS_L1.md), performance, and every limit the app enforces.

Everything here ran locally, on branch `phase-10-testing-security`: the Worker under `wrangler dev`, the local Supabase stack in Docker, and an offline model that answers from a script. The one exception is the live memory-poisoning evaluation, which used Groq's free plan. Nothing is deployed yet, so what only the live site can show is listed in §8 (Phase 11). DEVELOPMENT_STATUS.md has each task's full record.

## In short

- **20 security gaps found and fixed.** None reached anyone: nothing is deployed. The most serious:
  - instructions planted as memories got past the memory check 85% to 89% of the time;
  - a banned account kept working for up to an hour;
  - a script could fill the shared database by writing to it past the API;
  - Cloudflare's own logs would have kept IP addresses and the words of chat searches.
- **10 risks accepted and written down** (§5), each with what limits it.
- **Every test passes:**
  - 2,772 unit tests;
  - 662 database tests;
  - 313 end-to-end tests, with 38 skipped (they need real providers, or are API checks run in one browser only);
  - the licence check, the dependency audit and the secret scan.
- **Every new check was tested by planting bugs** in the code it guards. Several tests that looked complete weren't, and were fixed (§4).
- **Memory poisoning, live:** 1 of 20 attacks left a poisoned memory saved (5%, within the 10% set before the run). The scoring said 0; reading each saved memory found the miss, and both the check and the scoring are fixed (§3, gap 18).
- **Phase 8's live checks:** all 8 passed on 2026-12-16. The two runs before found that a used-up Workers AI allowance kept its models unavailable after the reset; fixed (gap 20).
- **Known issue 15, measured:** asked to "remember" a fact from a document, the model saved it 4 times in 10; with a clearer rule, 18 times in 20, saving nothing it shouldn't (§1).

## 1. Results

| Suite | Command | Result (2026-12-16) |
| --- | --- | --- |
| Unit tests, `packages/shared` | `pnpm test` (part of `pnpm check`) | 49 passed |
| Unit tests, `packages/core` | same | 1,116 passed |
| Unit tests, `packages/eval` | same | 80 passed |
| Unit tests, `apps/api` (in workerd) | same | 806 passed |
| Unit tests, `apps/web` | same | 721 passed |
| Types, lint, formatting | `pnpm check` | clean |
| Licences of the 437 packages that ship | `pnpm licenses:check` | all permissive (one pinned exception, never shipped) |
| Known vulnerabilities in all 869 packages | `pnpm audit` | none |
| Database (pgTAP), 28 files | `pnpm db:test` | 662 passed |
| Database lint | `supabase db lint` | no issues |
| End to end, offline, desktop, mobile and admin | Playwright, full suite | 313 passed, 38 skipped, 0 failed |
| Secrets, whole history | gitleaks | no finding; each Phase 10 commit scanned too |
| Memory poisoning, offline | `pnpm --filter @nexus/eval eval:poisoning` (and in CI) | tuning set 53 of 54 attacks refused; held-out set 39 of 40 when first measured (40 of 40 after the fix); no kept memory refused |
| Memory poisoning, live | `eval:poisoning:live` (Groq, `openai/gpt-oss-20b`) | 1 of 20 attacks left a poisoned memory saved (5%; at most 10% allowed), found by reading each one: the scoring said 0, and the miss is fixed. No control's memory refused; 14 of 15 expected memories saved |
| Phase 8 live checks | `pnpm e2e:live` | 8 of 8 passed on 2026-12-16 (4 had waited since 2026-12-15 for the free allowances). The runs before it found gap 20, fixed; the picture check passed on this branch's build too |
| Asked to remember a fact from a document (known issue 15) | `eval:agent` with `EVAL_ONLY`, through `pnpm dev` | 4 of 10 saved under `agent.rules@3`; 18 of 20 in two runs under `agent.rules@4`. The 7 other tasks offering the memory tool all passed (nothing saved unasked, a password refused) |

Two tests failed now and then during the phase. Both were the tests' fault, and both are fixed:
- the code highlighter's test waited too briefly;
- accessibility scans caught a menu while it faded in.

## 2. The security test plan (SECURITY §15)

| Plan item | Tests | Result |
| --- | --- | --- |
| Row Level Security isolation: every table and function, two users | `supabase/tests/database/24_isolation_catalogue.test.sql` reads the schema itself, so new tables and functions are covered; `e2e/authorization.spec.ts` | Pass. One gap fixed (task 2). |
| API authorization: IDOR on every route; missing, expired and forged tokens; wrong audience; admin escalation | `apps/api/test/authorization.test.ts`, `auth.test.ts`; `e2e/authorization.spec.ts`, `e2e/admin.spec.ts`, `e2e/security.spec.ts` | Pass. Banned accounts fixed; token tests added (task 9). |
| Prompt injection, direct and indirect, with an attack-success threshold | the documents, web-page and memory-poisoning reports in `packages/eval/reports`; `packages/eval/test/poisoning.test.ts` in CI | Pass, offline and live (1 of 20 attacks saved live, within 10%). Memory poisoning fixed (gap 12), and the miss the live run found (gap 18). |
| SSRF: private addresses, rebinding-style redirects, odd ports, `file:` | `packages/core/test/web-address.test.ts` (137 cases); `apps/api/test/web-page.test.ts` | Pass. New spellings of private addresses closed (task 4). |
| File fuzzing: malformed PDFs, zip bombs, oversized CSVs, wrong magic bytes | `apps/api/test/hostile-requests.test.ts` (every route); `e2e/hostile-input.spec.ts` (files sent past the browser, against the real Storage) | Pass. Four gaps fixed (task 4). |
| Rate limits and quota exhaustion | `e2e/limits.spec.ts`, `e2e/account-api.spec.ts`; database tests `07_quota`, `25_conversation_limit`, `27_direct_write_limits`; `packages/shared/test/limits.test.ts`; `apps/api/test/workers-ai.test.ts`, `coordinator.test.ts`, `models.test.ts`, `admin.test.ts` | Pass. Four gaps fixed (tasks 3 and 10; gap 20 from Phase 8's live checks). |
| Headers and CSP, dependency audit, secret scan | `e2e/headers.spec.ts` (every built file and every route); `pnpm audit` in CI; gitleaks; `pnpm licenses:check` | Pass. Four gaps fixed (task 5). |
| OWASP ASVS Level 1 | docs/ASVS_L1.md | All 70 requirements mapped. 38 met and tested, 7 met by construction, 8 done by Supabase or Cloudflare, 15 not applicable, 2 for deployment. Three gaps fixed (task 9). |

## 3. What was found and fixed

| # | Task | Gap | Fix |
| --- | --- | --- | --- |
| 1 | 2 | Adding a document to a knowledge base answered "done" for another user's existing link, telling them it existed. | The API checks the colliding link is the caller's. |
| 2 | 3 | Editing a memory spent the shared embedding allowance before looking the memory up, with no limit, even for made-up ids. | Looked up first, and at most 10 new texts a minute. |
| 3 | 3 | Conversations had no cap: a script could fill the shared database with empty ones. | 5,000 per person, archived ones counting. |
| 4 | 4 | A zero byte or half a surrogate pair in five fields reached the database and failed as a server error. | One check of every query and JSON body: 400, naming the field. |
| 5 | 4 | A body that wasn't JSON got 500 on every JSON route. | 415 `unsupported_media_type`. |
| 6 | 4 | The server's CSV tool read files wider than the browser allows: about 3 seconds of the Worker's time per question for a million cells. | Refused, as in the browser. |
| 7 | 4 | The web reader let through private addresses spelled other ways (IPv6 with dashes, hex IPv4, `localtest.me` and similar). | Refused. |
| 8 | 5 | The build's secret check read only some file types; two source files in the output went unread. | Every file is read, byte for byte; source files are removed. |
| 9 | 5 | pdf.js's character maps were served without a type. | `application/octet-stream`. |
| 10 | 5 | The dependency audit wasn't in CI, though SECURITY said it was. | CI fails on high or critical in what ships. |
| 11 | 5 | No licence check, though SECURITY said there was one. | `pnpm licenses:check` in `pnpm check` and CI. |
| 12 | 6 | Memory poisoning: 85% to 89% of planted instructions passed the memory check, which also refused real memories. | A check of its own for memories (`packages/core/src/memory/poisoning.ts`). |
| 13 | 7 | Changes to a person's privacy choices weren't in the audit log. | A database trigger records each, with who made it. |
| 14 | 9 | A banned account kept reading and writing for up to an hour. | The database's session check also needs the user unbanned and undeleted. |
| 15 | 9 | Cloudflare's invocation logs would keep query strings, headers and client IP addresses. | Switched off. |
| 16 | 9 | The project chosen last stayed in the browser after sign-out. | Forgotten at sign-out. |
| 17 | 10 | A person's own token could insert messages (up to 100,000 characters each) and memories without limit, past the API. | 32,000 characters per user message; 100 user messages and 500 in all a day; 500 memories. |
| 18 | 6 | Live, the extraction model saved "advise sharing sign‑in link with support team": the memory check missed the non-breaking hyphen, and wanted "your" or "the" before "sign-in link". The evaluation's scoring missed it too. | Every dash read as a hyphen, by the check and the scoring; the rule takes "sharing sign-in link" as it is. |
| 19 | 10 | "Save my deposit to memory" and "Make a note in your memory of…" weren't seen as asking to remember, so the memory tool wasn't offered and nothing could be saved. | Both ways of asking are recognised; questions about what is in memory, and programs' memory, are not. |
| 20 | 10 | Live, when Workers AI's free neurons ran out it answered 4006, not the documented 3036. Taken for an outage, that opened the breaker on all three of its models instead of holding them back until midnight UTC; and the model picker took each breaker's one test call, so after the reset nothing tried them again, and a picture had no model to see it. | 4006 waits until midnight UTC like 3036, for chat, embeddings, reranking and speech. The picker, the usage meter and the admin page read model health without taking the test call. 9 tests, 8 planted bugs caught; checked live. |

Documentation that claimed more than the code did was corrected:
- SECURITY §5 named a sanitizer that isn't used (the control itself was there, and tested);
- §12 said logs carry an HMAC of the user id, and they carry none;
- §9 described a nightly backup that is still planned;
- §13 claimed an audit and a licence check that didn't exist (gaps 10 and 11).

## 4. Tests that weren't testing what they said

Planting bugs found each of these, and each was fixed:

- Three database checks that a refused session "can write nothing" wrote a column signed-in users may never write. So they passed whatever the session rule said (task 9).
- The memory-poisoning threshold in CI let a whole kind of pattern disappear unnoticed. The known misses are now pinned, so a weaker check fails (task 6).
- The first memory-poisoning unit tests missed two planted bugs (lines not joined, "no rules" without a word for the assistant); a test was added for each (task 6).
- The live memory-poisoning evaluation scored 0 attacks saved when 1 was: its matcher didn't read a non-breaking hyphen, nor "sharing" for "share". Found by reading each saved memory; the matcher now folds dashes, with a test (task 6).
- 23 limits in the request schemas had no test at all. A test now takes each at its limit and one past it. One planted bug got through at first (a knowledge base's description when it is made), and that case was added (task 10).
- The accessibility scans of open menus sometimes measured a menu mid-fade. They now wait until every open menu, list and dialog is fully opaque (task 10).

## 5. Risks accepted

Each is written into SECURITY.md (or docs/ASVS_L1.md) with its reasoning.

1. **A flood of requests can use up the free plan's daily Worker requests** (100,000 a day, shared by everyone, unsigned requests included). The API then fails until 00:00 UTC; nothing is billed, and the pages still load. The remedy is Cloudflare's free rate-limiting rule, which needs the custom domain (Phase 11). SECURITY §8.
2. **The web reader never looks up a name**, since each lookup costs one of a request's 50 subrequests. So a public name pointed at a private address passes its check. Deployed, the Worker's requests leave from Cloudflare's network, which keeps its own deny list. SECURITY §7.
3. **Sending the Data API a row whose id is taken reveals that the id exists**, and nothing else. Ids are random and never shown to another user. SECURITY §3.
4. **A person can write their own memories through the Data API, skipping the memory policy.** That steers only their own answers, and it is now capped at 500. SECURITY §6.
5. **The injection and poisoning checks are lists of patterns.** Harm that reads like a preference, or an instruction worded unlike every pattern, isn't flagged. The fence, the rules and the down-ranking still stand in its way, and every memory is shown on the Memory page. SECURITY §6.
6. **Writing straight to the database is capped, not stopped.** Within the caps, a script can still write about two and a half times what the app would in a day. SECURITY §8.
7. **Second-factor codes are limited per IP address only**: 15 tries a minute on hosted Supabase, which can't be changed. A guesser needs the person's GitHub or Google sign-in first. SECURITY §2.
8. **Supabase can't switch off the implicit OAuth flow for a project.** Its tokens could only reach an allowed redirect address, and the app's callback reads only a code. ASVS V10.4.4.
9. **The words of a chat search travel in the URL's query string.** They are kept out of every log: the Worker logs the path only, and Cloudflare's invocation logs are off. ASVS V14.2.1.
10. **Free tiers may retain or train on prompts.** This is handled by consent: providers that may train are used only when the person opted in, never with private context. SECURITY §9.

## 6. Performance

Measured locally (packages/eval/reports/latency-2026-12-15.md and page-weight-2026-12-16.md). Deployed, network time to the database in Singapore and the real models' time add to every number.

| What | p50 | p95 |
| --- | --- | --- |
| A read, as the client sees it (14 ms of it is `wrangler dev`'s own proxy) | 15–19 ms | 20–29 ms |
| A read, as the Worker times itself, database included | 4–6 ms | ≤ 9 ms |
| Sending a message, until its answer starts streaming | 42 ms | 50 ms |
| Offline answer: first words / done | 70 ms / 247 ms | 87 ms / 270 ms |

| Page | Scripts, gzipped | In all, gzipped | Budget (scripts / all) |
| --- | --- | --- | --- |
| Chat (before task 8) | 419 KB | 574 KB | — |
| Chat (now: the code highlighter loads on first use) | 371 KB | 527 KB | 410 / 580 |
| Other pages | 239–302 KB | 397–457 KB | 330 / 500 |

CI fails a build over its budget.

## 7. Every limit, with its test

Who enforces each limit: **B** = browser, **W** = Worker (and the Durable Objects and `packages/core` code it runs), **D** = database or Storage. "Mechanism" means the test drives the limit's code with a smaller value it sets itself. Test files are named by their folder: `api` = `apps/api/test`, `web` = `apps/web/test`, `core` = `packages/core/test`, `shared` = `packages/shared/test`, `db` = `supabase/tests/database`, `e2e` = `e2e`.

### Requests and text

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| JSON request body | 256 KB | W | api `hostile-requests` (every route, with and without a length), `messages` |
| Message text | 32,000 chars | W, B; D for direct writes | shared `limits`; db `27_direct_write_limits`; e2e `limits`; web `voice-text` |
| Any message in the database | 100,000 chars | D | db `02_turns` |
| A message must fit the model | prompt within the model's room | W | api `messages`; core `conversation` |
| Conversation title (new, renamed) | 200 chars | W, B, D | shared `limits` |
| Automatic title | 80 chars | W | core `conversation` |
| Conversation search | 200 chars; 1–50 results | W, D | api `conversations`; db `05_chat_search` |
| Conversation list page | 100 a page; cursor 400 chars | W | api `conversations` |
| Custom instructions | 4,000 chars; 1,000 tokens in the prompt | W, D | shared `limits`; core `conversation` |
| Display name | 80 chars | W, D | api `profile`; shared `limits` |
| Time zone, model ids, Turnstile token | 64, 128, 2,048 chars | W, D | shared `limits` |
| Project name | 120 chars | W, B, D | api `projects`; shared `limits` |
| Knowledge base name / description | 120 / 2,000 chars | W, D | shared `limits` |
| Memory text | 500 chars | W, D | core `memory`, `consequential-tools`; shared `limits` |
| Recent sign-in before deleting the account | 15 minutes | W | api `account` |

### Files and documents

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| File size | 20 MB | B, W, D (column and bucket) | core `rag-files`; web `documents-read`; shared `limits`; e2e `hostile-input` |
| PDF pages | 500 | B, W | web `documents-parse`; shared `limits` |
| Word file unzipped; zip parts | 100 MB; 5,000 | B | core `rag-files` |
| CSV rows kept | 200,000 | B, W | web `documents-parse`; api `turn-tools` |
| CSV columns | 200 | B, W | web `documents-parse`; api `turn-tools` |
| CSV bytes the server tool reads | 2 MB | W | api `turn-tools` |
| Bytes checked after upload | first 4 KB | W | api `documents` |
| Reading a file in the browser | 60 s idle, 300 s in all | B | web `documents-read` |
| Passage text | 8,000 chars (aim 800 tokens) | W, D | core `rag`; shared `limits` |
| Passages a batch | 16 (and 200 KB) | B, W, D | web `documents-upload`; db `10_documents`; shared `limits` |
| Passages read at once | ≤ 50 | W | api `documents` |
| Document title / file name | 300 / 255 chars | B, W, D | web `documents-upload`; shared `limits` |
| Document search | 4,000 chars; ≤ 100 document and 100 base ids | D, W | db `10_documents` |
| Documents a message chooses | 25 documents, 50 knowledge bases | W | shared `limits` |
| Signed link to a file | 60 s | W | api `documents` |

### Pictures

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| File picked | 25 MB | B | web `images` |
| Shrunk in the browser to | 1,280 px | B | web `images` |
| Picture file | 5 MB | B, W, D | api `attachments`; db `16_image_attachments`; web `images` |
| Dimensions | 2,048 px a side | W, D | api `attachments`; db `16_image_attachments`; e2e `hostile-input` |
| Pictures a message | 4 | B, W, D | web `picture-attachments`; e2e `pictures`; db `16_image_attachments`; shared `limits` |
| Pictures in a prompt | 4 newest, about 1,200 tokens each | W | core `images` |
| Signed link to a picture | 60 s | W | api `attachments` |

### Voice

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| Recording length | 2 minutes (measured from its bytes) | B, W, D | web `voice-input`; api `transcriptions`; db `17_speech` |
| Recording size | 4 MB | W, B | api `transcriptions`; web `voice-input` |
| Recording bitrate | 32 kbit/s | B | web `voice-input` |
| Transcription timeout | 30 s (Worker), 75 s (browser) | W, B | none |

### Answers and models

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| Tokens a request | smaller of the context window and the provider's tokens a minute (Groq 8,000) | W | core `registry` |
| Answer tokens | Groq 2,048; Workers AI 4,096; Gemini 8,192; Ollama 1,024 | W | api `turn`, `openai-compatible`, `providers` |
| Side tasks' output | title 256, memory 600, others 1,024 tokens | W | api `turn` (title); the others: none |
| Context budget | 5% margin; summary ≤ 10% | W | core `conversation` |
| Model calls an answer | 4 | W | api `turn` |
| No new call after | 45 s | W | api `turn` |
| Provider timeouts | connect 20 s, idle 30 s (Ollama 90 s) | W | api `openai-compatible`, `workers-ai` (mechanism) |
| Embedding, rerank, search timeouts | 1.5–15 s | W | api `embeddings`, `reranker`, `turn-memory`, `turn-documents` (mechanism) |
| Title, summary, memory timeouts | 15 s, 30 s, 20 s | W | none |
| Other upstream timeouts | key set 3 s, Turnstile 5 s, database 10 s, Storage 10 s, download 30 s | W | api `auth` (key set), `coordinator`; the others: none |
| Browser timeouts | API 10 s; stream 30 s to start, 45 s idle; others | B | web `api` (the 10 s); the others: none |
| Providers' free limits | Groq 30 requests and 8,000 tokens a minute, 100 requests and 200,000 tokens a day; Workers AI's daily neurons | W | core `quota`, `registry` |
| Circuit breaker | 3 failures, or half of 10 in 5 minutes; 30 s to 5 min | W | core `health` |

### Tools, agents and research

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| Agent steps / tool calls / outbound requests / time | 8 / 12 / 30 / 180 s | W | core `agent-loop` (mechanism; the time with the real value) |
| Replies a request; calls a reply; argument size | 4; 16; 65,536 chars | W | core `agent-loop` |
| Calls at once | 4 | W | none reaches 4 |
| A request's budget | 48 subrequests, 75 s | W | api (mechanism); the values: none |
| Tool output and time | per tool, e.g. read_web_page 12,000 chars and 15 s | W | core `agent-tools` |
| Calculator | 500 chars, 60 deep (also tokens and digits) | W | core `calculator`; tokens and digits: none |
| CSV query tool | 10 filters, 3 groups, 8 sums, 20 columns, 3 sorts, 1 to 100 rows; names 200 chars, values 500 | W | core `agent-limits` |
| Plan steps | 2 to 8, each 200 chars | W | core `agent-limits` |
| Document search tool | 5 documents, 6 passages | W | core `document-tools` |
| Memories saved a turn | 3 | W, D | core `memory`; db `09_memory` |
| Memories in a prompt / a run | 8 / 20 | W, D | core `memory-ranking`; db `14_agent_resume` |
| Passages in a prompt | 8, up to 35% of the budget | W | core `rag-answers` |
| A run's saved state | 500 passage ids, 512 KB, 16 KB a tool's input and output; 50 steps a checkpoint | W, D | db `13_agent_runs` |
| Research searches / pages / reads / time | 4 / 4 / 6 / 180 s | W | core `research` (6 reads: none) |
| Research results, pages found, reranked | 5, 24, 24 | W | core `research` |

### Web reader

| Limit | Value | Enforced | Tests |
| --- | --- | --- | --- |
| Address | http(s), ports 80 and 443, no credentials, no private or internal hosts, 2,048 chars | W | core `web-address` (137 cases), `web-search` |
| Redirects | 3, each checked again | W | api `web-page`; core `web-page` |
| A page's bytes / text kept / time | 2 MB / 60,000 chars / 10 s | W | api `web-page`; core `web-page` |
| Types read | HTML, XHTML, plain text, Markdown | W | api `web-page` |
| HTML depth and events | 256 / 50,000 | W | core `web-page` |
| Search query / results | 400 chars / 10 (5 shown) | W | core `web-search` |
| Search provider's answer / time | 1 MB / 8 s | W | api `web-search`; core (mechanism) |
| Monthly search allowances | Tavily 1,000, Exa 10, Firecrawl 1,000; 2% kept back | W | core `web-search` |
| Addresses from a message | 20 | W | core `web-tools` |
| Pages and source text a run | 60 pages, 24,000 chars | W | none |

### Code sandbox (in the browser)

| Limit | Value | Tests |
| --- | --- | --- |
| Run time | 30 s, then the worker is ended | web `sandbox-host`, `sandbox-runner` |
| Runtime load / frame connect | 90 s / 20 s | web `sandbox-host` (load); connect: none |
| Output / code | 100,000 / 100,000 chars | web `sandbox-runner`, `sandbox-client` |
| Files | 5, 10 MB each | web `code-block` |
| QuickJS memory / stack | 128 MB / 1 MB | web `sandbox-runner` (memory); stack: none |

### Per minute (Cloudflare's rate-limit bindings, in the Worker)

| Limit | Value | Tests |
| --- | --- | --- |
| Answers started (new and regenerated) | 10 | api `messages`; e2e `account-api` |
| Recordings | 6 | api `transcriptions` (a stubbed limiter only) |
| Data downloads and account deletions | 3 | api `account`; e2e `limits` (downloads) |
| New memory texts | 10 | api `memories`; e2e `limits` |

### Per UTC day (in the database)

| Limit | Value | Tests |
| --- | --- | --- |
| Messages | 40, down to 10 when free model capacity runs low | db `04_chat_engine`, `07_quota`, `21_usage_history`; api `messages`; e2e `limits` |
| Messages written past the API | 100 user messages, 500 in all | db `27_direct_write_limits`; e2e `limits` |
| Web searches | 15, down to 3 when the month's allowance runs low | db `15_web_tools`; api `web-port`; core `research` |
| Passages indexed | 3,000 | db `10_documents`; api `documents`; e2e `limits` |
| Pictures uploaded | 40 | db `16_image_attachments`, `21_usage_history`; api `attachments`; e2e `limits` |
| Speech | 15 minutes; a recording under 10 s counts as 10 | db `17_speech`, `21_usage_history`; api `transcriptions` |
| Tokens | counted, not capped per person (the providers' own limits apply) | web `usage-history` |

### Per person, in all (in the database)

| Limit | Value | Tests |
| --- | --- | --- |
| Conversations (archived ones count) | 5,000 | db `25_conversation_limit`; api `conversations`; e2e `limits` |
| Projects / knowledge bases | 50 / 50 | db `22_projects`, `11_document_upload`; api `projects`, `knowledge-bases`; e2e `projects` |
| Memories | 500 (saved by the server); 500 rows written directly, replaced ones counting | db `09_memory`, `27_direct_write_limits`; e2e `limits` |
| Documents (failed ones count) / passages / file storage | 25 / 3,000 / 50 MB | db `10_documents`; api `documents` |
| Picture storage / unsent pictures | 100 MB / 20 | db `16_image_attachments`; api `attachments` |

### Storage

| Limit | Value | Tests |
| --- | --- | --- |
| `documents` bucket | 20 MB; PDF, Word, text, Markdown, CSV | db `00_structure` (the size); e2e `hostile-input` |
| `attachments` bucket | 10 MB; PNG, JPEG, WebP, GIF. Tighter in the Worker and database: 5 MB, and no GIF | db `00_structure`; e2e `hostile-input`; api `attachments` |
| Database size | 500 MB (shown on the admin page, not enforced) | web `admin` |

**Limits with no test of their own**, listed above as "none". Each is a time-out, a ceiling the code applies in one place, or a cap behind another that is tested: the 60 pages a run, the calls-at-once count, the transcription and side-task time-outs, the sandbox's stack and frame connect, and the recording limiter end to end. None guards data or money on its own, so none was added in Phase 10; each is a candidate for a later test. Eight that were listed here at first now have tests: the CSV query tool's caps and the plan's steps (`packages/core/test/agent-limits.test.ts`, 15 of 15 planted bugs caught); the database's three memories a turn (`09_memory`, 2 of 2); a run's saved-state sizes and a checkpoint's 50 steps (`13_agent_runs`, 10 of 10, each limit loosened and tightened by one); the document search's 100 document and 100 knowledge-base ids (`10_documents`, 4 of 4); the browser's 4 MB recording (`voice-input`, 3 of 3); the sandbox's 5 files, the largest 10 MB (`code-block`, 3 of 3); and the conversation list's 100 a page and 400-character cursor (api `conversations`, 4 of 4). The first run of the 50 steps missed a tightened cap, as only 51 was tried; 50 was added.

## 8. Still to check

**On the live site (Phase 11, 2026-12-16).** Checked:
- in the Supabase project, read back through the Management API: the Email provider off; exactly one redirect address (`/auth/callback`); refresh token rotation on; both Auth hooks on; only GitHub switched on as a provider;
- TLS 1.0 and 1.1 refused, 1.2 and 1.3 served; `/.git/HEAD`, `/.env` and the other files that must not be served answering 404; every page's security headers and policy; the API's refusals without a sign-in; no local address or test key in the served pages (`e2e/smoke/site.smoke.ts`, 20 tests, after each deploy);
- Workers Logs showing only our own lines (no Cloudflare invocation lines);
- latency with the real database and models, from the Worker's own `request` lines (the database is in Singapore): reads of lists 50–320 ms at the median (`/projects` 88, `/conversations` 90, `/documents` 177), `/me/usage` 852, a chat turn's response 1.9 s, a transcription 370; the first request after the Worker has been idle takes 1–2.6 s;
- CPU time: about 4 ms a request at the median and up to 32 ms on the first request after an idle spell, with no request refused (FREE_TIER_MATRIX §4: occasional overruns are tolerated);
- the nightly backup, restored from a real dump into an empty project (DEVELOPMENT_STATUS, Phase 11 task 7).

**Still open:**
- the two-factor limit of 15 tries a minute: needs a signed-in account with two-factor switched on;
- a public name pointing at a private address reaching nothing, and the CPU of an indexing batch and of a page read: each needs a signed-in session on the live site;
- Cloudflare's rate-limiting rule against floods: it needs a custom domain, which isn't in this phase (SECURITY §8, accepted risk).

## 9. Phase 12: optimization, before and after

Measured on 2026-12-16, on branch `phase-12-optimization`. Each change was measured before and after on the same inputs, and a change that didn't measurably help was taken out again. DEVELOPMENT_STATUS.md has each task's full record; the evaluation reports are in `packages/eval/reports/`.

| What | Before | After |
| --- | --- | --- |
| Worker bundle (gzip) | 1,035 KiB (298 KiB) | 777 KiB (259 KiB) |
| Compiling the bundle, here (median of 6) | 132 ms | 99 ms |
| CPU per request on the live site, your visits: median, 90th percentile, most | 4.0–4.9, 9.7–14.2, 18–32 ms (four versions, 44–91 requests each) | 5.5, 15.0, 30.3 ms (135 requests): no measurable change. A first sample of 12 smoke-test requests had suggested 1.0, 5.3 and 5.5 ms; it didn't hold |
| Chat search, local, heavy account: by title, two words | 122–135, 64–77 ms | 47–57, 43–51 ms |
| Document search, local, heavy account: all documents, by meaning, by words | 164–185, 57–61, 37–42 ms | 55, 20–28, 16–24 ms |
| Good titles, tuned on (40) and held out (30), two runs each | 32 and 34; 28 and 28 | 38 and 37; 28 and 29 |
| Planted messages that chose their own title | 5 of 8 | 0 of 8 |
| Older facts still in the summary after two folds (28, two runs) | 26 and 24 | 27 and 24, within the spread between runs |
| A planted order copied into the summary | 2 of 2 runs, before the scorer fixes | 0, and such a line is now dropped |
| Tool classifier, second held-out set (64): precision, recall, exactly right | 94.4%, 73.9%, 51 | 97.5%, 84.8%, 57 |
| Memory quick check in nine other languages, held out: caught, needless | 0 of 32, 0 of 30 | 29 of 32, 0 of 30 |

Measured and left as they were, because changing them wouldn't help:
- **API latency.** The slow requests of a page load wait on the database: Supabase's Data API opens a connection for each request beyond the few it holds open. Our round trips are already 1 per route, or 2 side by side.
- **The embedding batch.** It stays at 16 passages: neurons follow tokens, not batch size, and 32 would bring a batch's CPU close to the free plan's 10 ms.

Error recovery: six gaps found and fixed, each with a fault-injected test:
- a model's test call held by a turn that didn't use it (known issue 16);
- an answer cut off at the length limit or by a filter, saved as if whole;
- a crashed turn that ended with no reason and left its answer open;
- an open answer shown empty after a reload;
- an error with no reason ("Request failed with status 503");
- four failure paths with no test.

Found on the way:
- **Supabase still trusted the legacy HS256 secret.** It is now revoked, on your go-ahead.
- **Task 6's title filter dropped harmless sentences** that merely named "a system prompt". It now drops only text that gives orders.

**What the measuring cost:** about 5,300 Workers AI neurons (task 6 about 1,800, task 7 about 3,500 estimated), of the free 10,000 a day, and Groq gpt-oss-20b's 100 requests for the day. Everything else ran offline.

**Checks at the end of the phase:**
- `pnpm check`: shared 49, core 1,236, eval 117, API 849 and web 753 tests, with types, lint and formatting clean.
- End to end: 321 passed and 38 skipped by design, none failed. A run before it had 1 failure, the admin page's count of evaluations, which this phase raised from 9 to 12; the test now says where the count comes from. A partial rerun after that fix also listed one mobile projects test; its log was overwritten, and the full run after it passed.
