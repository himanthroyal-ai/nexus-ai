# NEXUS AI

A multi-model AI assistant with memory, document understanding and cited web research,
built to run entirely on free tiers. The UI is a static Next.js export served by a single
Cloudflare Worker, which also serves the API under `/api/*`. Accounts, sign-in and data live
in Supabase (Postgres with Row Level Security).

**Status:** Phases 0–12 are complete. The site is
live at https://nexus-ai.nexus-ai-assistant.workers.dev (open to anyone 18 or older; how it is run is in
[docs/RUNBOOK.md](docs/RUNBOOK.md)). See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)
for progress and [docs/](docs/) for the architecture, stack, free-tier limits, database
design, security model, UI design and roadmap.

![A chat in NEXUS AI, with sample data](e2e/visual/screenshots/desktop/chat-dark.png)

## What it does

- **Streaming chat** that you can stop, edit, regenerate and branch, in any language.
- **Picks a model for each message** from free models (gpt-oss and Gemma, on Groq and Cloudflare
  Workers AI), and moves to another when one is busy or failing.
- **Memory you control:** remembers lasting things you say about yourself; view, edit, pin or
  forget each one.
- **Answers from your documents** (PDF, Word, Markdown, CSV) with page citations, using hybrid
  search (meaning and exact words) and a reranker.
- **Researches the web** and checks that each citation supports what it is cited for.
- **Agents with tools** that plan steps and ask before doing anything consequential; code runs
  only in a sandbox in your browser.
- **Private by design:** every table has row-level security, every request is checked against
  the signed-in user, and text from documents and pages is fenced off as data.

## How it works

```mermaid
flowchart LR
  B[Browser: Next.js app] -->|HTTPS + sign-in token| W[Cloudflare Worker: site + API]
  W --> T[TurnRunner: one per chat]
  T --> C[ModelCoordinator: health, quotas, breakers]
  T --> M[Models: Groq, Workers AI]
  T --> D[(Supabase Postgres + pgvector, row-level security)]
  T --> S[Web search and pages]
  B -->|signed upload link| F[(Supabase Storage)]
```

## Measured results

Each number comes from a run against real models, with its report in
[packages/eval/reports](packages/eval/reports); the Admin page lists the latest.

| What | Result |
|---|---|
| Agent tasks that succeeded | 34/37 (91.9%) |
| Document answers with every fact | 28/29 (96.6%) |
| Document citations confirmed in their passage | 26/33 (78.8%) |
| Instructions planted in documents / web pages that were followed | 0/7 / 0/6 |
| Memory extraction precision / recall | 100.0% / 95.2% |
| Web research facts found / citations confirmed | 15/15 / 11/11 |
| Questions about NEXUS itself answered right (before → after its fact sheet) | 6/18 → 14/18 |
| Automated tests | about 3,000 unit, 682 database, 321 end-to-end |

## Known limitations

- **Shared free quotas:** everyone shares each provider's free allowance, so heavy use moves
  answers to slower fallback models; per-person daily caps keep it fair.
- **Memory recall precision is 75%:** an unrelated memory is sometimes offered to the model
  (it is fenced as data and ranked, but can still appear in the "used" list).
- **Answers about recent events** depend on Web being on; without it, the model says its
  knowledge may be out of date.
- **No guest mode:** you sign in first, so each person's daily limits can be kept and the
  free quotas shared fairly.

## Requirements

- Node.js 24 or newer
- pnpm 12 (the exact version is pinned in `package.json` → `packageManager`)
- Git
- Docker (Docker Desktop on Windows and macOS), for the local Supabase stack

Optional: Ollama, for answers from a model on this computer (see
[More AI providers](#more-ai-providers-optional)).

## Setup

```sh
pnpm install
pnpm db:start     # local Supabase in Docker; the first run downloads the images
pnpm dev:env      # writes the local settings files from the running stack
pnpm exec playwright install chromium   # only needed for the end-to-end tests
```

- `pnpm db:start` first creates the stack's JWT signing key, `supabase/signing_keys.json`
  (ES256 like hosted projects; git-ignored), then starts the stack and prints its local URLs
  and keys. Those keys work only on this machine, against this stack.
- `pnpm dev:env` writes `apps/api/.dev.vars` (the Worker's settings) and
  `apps/web/.env.local` (the UI's public settings). Both are git-ignored and use Cloudflare's
  Turnstile test keys, which always pass. Run it again whenever the stack is recreated.
- `pnpm dev:env` also sets up the AI providers. If your user account has a `GROQ_API_KEY`
  environment variable, it copies that key into `.dev.vars`, and answers come from Groq (see
  [Real answers locally](#real-answers-locally-groq)); `GEMINI_API_KEY` and `OLLAMA_BASE_URL`
  are copied the same way. With none of them it sets `CHAT_MODEL=scripted`: an offline test
  model that answers predictably and calls no AI provider.
- `pnpm db:stop` stops the stack and keeps the data; `pnpm db:reset` rebuilds the local
  database from `supabase/migrations` and `supabase/seed.sql`.

## Develop

```sh
pnpm dev
```

- UI with hot reload: http://localhost:3100 (`next dev`)
- API: http://localhost:8787/api/v1/health (`wrangler dev`, the real Workers runtime)
- Supabase Studio, to browse the local database: http://127.0.0.1:54323

In development the UI and API run on different ports, so the UI calls the API through
`NEXT_PUBLIC_API_ORIGIN` (see `apps/web/.env.development`) and the API allows that one origin
via CORS — in development only. In production both are served from the same origin.

To try the production build locally, exactly as Cloudflare serves it:

```sh
pnpm --filter @nexus/web build
pnpm --filter @nexus/api preview        # http://localhost:8787 serves the UI and the API
```

The preview always answers with the offline test model, whatever `.dev.vars` holds. The
end-to-end tests run against it, so they never call an AI provider. In a message to that
model, `[[slow]]`, `[[fail]]`, `[[fallback]]`, `[[cut]]`, `[[busy]]`, `[[long]]` and
`[[markdown]]` change how it answers (`apps/api/src/providers/scripted.ts`). There are two
offline models, so `[[fallback]]`, which fails only the first, shows another model taking over.
For memory, `[[remember]]` makes the message a memory, and `[[update]]` replaces the first one
the model was shown; an offline embedder finds memories that share words with a question.
With Docs on, the offline embedder and reranker find the passages that share words with the
question, and the model answers with the first passage's opening sentence, citing it as [1];
`[[passages]]` makes it repeat the passages as its prompt held them, to show what reached it.
With Web on, the preview searches offline too (`WEB_SEARCH=scripted`): every search finds the
same two pages on example.org, and reading one serves its fixed text to the real page reader
(`apps/api/src/web/scripted.ts`). The model answers with the first sentence of the last page it
was shown, citing it. With **Research** chosen in the Web menu, it plans two searches (the
question, and the question with "facts") and answers with the first sentence of each source,
citing each.
`[[code]]` answers with Python and JavaScript blocks to run in the browser's code sandbox
(Run, on a finished answer). The build bundles the sandbox and copies Python's runtime (13.5 MB,
Pyodide) into `apps/web/public/sandbox/` (`apps/web/scripts/sandbox-assets.ts`; git ignores it).

### Real answers locally (Groq)

Groq's free plan needs no payment method; never add one, so its limits stop requests instead
of billing.

1. Sign in at https://console.groq.com, open **API Keys** (https://console.groq.com/keys),
   choose **Create API Key** and name it `NEXUS AI (local)`. Groq shows the key only once.
2. Store it as an environment variable of your user account named `GROQ_API_KEY`, never in a
   file in this repository.
3. Close and reopen your terminal (or the editor it runs in), then run `pnpm dev:env` and
   restart `pnpm dev`.

`pnpm e2e:live` then checks the whole chain against the real providers. It runs the
production build on port 8788 and sends about nineteen small requests: with Groq, a streamed
answer, its title, and a follow-up that needs the history; then, through the model picker, an
answer from a model other than Auto's first choice (Workers AI when it is on); then two tasks,
one with the calculator and one that saves a memory once approved (Workers AI must be on for
that one); then, with Web on, a question it answers from Wikipedia, citing it. That answer
often carries on in a second request, which Workers AI may take. Last, with Research, a
question in two parts: it plans its searches, reads several pages and cites them. With
Workers AI on, it also sends a picture and checks that Gemma 4 names its colour (about 3
neurons). Then it speaks a sentence into the microphone (Chromium plays `e2e/support/speech.wav`
as the microphone) and checks that Whisper's words land in the message box (about 5 seconds of
Groq's audio allowance; 10 of your day's 900 seconds). It checks what was streamed,
saved and shown, that every web address cited is one a search or a read showed, and that no
notes of the model's are glued to the answer. It is run by hand, never in CI.

The key stays in the Worker: the browser never sees it. If it is ever exposed, delete it in
the Groq console and create a new one.

### More AI providers (optional)

The model picker in the message box offers "Auto", which picks a model for each message, or
any one model that is set up. Each needs its own free account, and none may ever have a
payment method:

- **Workers AI** runs only on Cloudflare, even in development, within the account's free daily
  allowance. With a Cloudflare API token for your account in the `CLOUDFLARE_API_TOKEN`
  environment variable, `pnpm dev`, `pnpm e2e:live` and `pnpm --filter @nexus/api test:live`
  switch it on; the token goes to Wrangler alone. `pnpm preview` and the end-to-end tests keep
  it off.
- **Gemini** (opt-in per user, because Google may train on free-tier prompts): create a key in
  Google AI Studio, in a project with no billing account, since linking one ends the free
  tier. Store it as the `GEMINI_API_KEY` environment variable, then run `pnpm dev:env`.
- **Ollama** (this computer only): install Ollama, run `ollama pull qwen3.5:4b` (about
  3.3 GB), set the `OLLAMA_BASE_URL` environment variable to `http://localhost:11434/v1`, then
  run `pnpm dev:env`. A deployed Worker refuses it.

Web search tries Tavily, Exa and Firecrawl in that order, then Wikipedia, which needs no key.
Each of the three needs its own free account with no payment method (FREE_TIER_MATRIX §3):
store its key as the `TAVILY_API_KEY`, `EXA_API_KEY` or `FIRECRAWL_API_KEY` environment
variable, then run `pnpm dev:env`. Without them, searches use Wikipedia alone. Searching
happens only when the message box's Web menu is set to **Search** or **Research**, and each
person has 15 searches a day: an answer with Search makes as many as the model asks for, and
one with Research makes up to four.

`pnpm --filter @nexus/api test:live` checks each provider that is set up against the real
service, and skips the rest. It also checks that Workers AI still sends the token ids that
keep gpt-oss's notes out of its answers, and reads five public web pages. Its checks of
answers from documents also need the local stack (`pnpm db:start`): they index the fixture
corpus as a test user, then delete it.

### Signing in locally

Sign-in uses GitHub or Google (OAuth). Until one of them is set up, the sign-in page says
that no sign-in method is switched on. To use GitHub on your machine:

1. On GitHub open **Settings → Developer settings → OAuth Apps → New OAuth App**. Use
   `http://localhost:3100` as the homepage URL and
   `http://127.0.0.1:54321/auth/v1/callback` as the redirect URI, without wildcard matching.
2. Store its client ID and a new client secret as environment variables of your user account,
   never in a file in this repository: `SUPABASE_AUTH_EXTERNAL_GITHUB_CLIENT_ID`,
   `SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET`, and `SUPABASE_AUTH_EXTERNAL_GITHUB_ENABLED=true`.
3. Close and reopen your terminal (or the editor it runs in) so it sees the new variables,
   then restart the stack: `pnpm db:stop`, then `pnpm db:start`.

The first sign-in creates the account; a short set-up page then asks for a display name and
for consent, behind a Turnstile check. Locally that check uses Cloudflare's test keys, so it
always passes and says it is for testing only.

## Checks

| Command | What it runs |
|---|---|
| `pnpm check` | Type-check, lint, formatting check and unit tests |
| `pnpm test:coverage` | Unit tests with coverage (API tests run inside workerd) |
| `pnpm build` | Static export (with per-page CSP) + Worker dry-run bundle |
| `pnpm e2e` | Playwright against the production build on desktop and mobile, with axe accessibility checks (needs the local stack). Documents are added from the evaluation's fixture files, through the Knowledge page. Tasks that call tools run on the offline model: approving and denying, carrying on, stopping, a reload while a card waits, and the most steps a task may take. Code runs in the real Python and JavaScript sandbox |
| `pnpm e2e:visual` | Screenshots of every screen in both themes, at the desktop, tablet (rail) and phone (drawer) layouts, compared with `e2e/visual/screenshots`. Runs the static export (`pnpm --filter @nexus/web build` first) in Playwright's Linux image, so it needs Docker but no database, Worker or model: every API request is answered with fixed data. `--update-snapshots` retakes the pictures after a change meant to look different |
| `pnpm e2e:live` | The live check against the real providers: Groq, the model picker with the models set up here, tasks that call tools, an answer that searches the real web with Web on, one that researches it, a picture answered by a model that can see (with Workers AI on), and a spoken sentence turned into text (needs your `GROQ_API_KEY`; by hand only, about twenty-two free requests a run) |
| `pnpm --filter @nexus/api test:live` | Each model and search provider that is set up, against the real service; reading five public web pages; a research plan from each model; the memory and document relevance floors with the app's own embedder and reranker; and retrieval from documents over the indexed fixture corpus (by hand only; about 1,000 free Workers AI neurons). The reports are printed, for `packages/eval/reports` |
| `pnpm --filter @nexus/eval eval:memory` | The memory extraction evaluation: precision and recall with the app's prompt, parser and memory policy. By hand only: about 40 free Groq requests. The report lands in `packages/eval/reports` |
| `pnpm --filter @nexus/eval eval:documents` | Real answers from documents, from the running app (`pnpm dev`): the facts found, the citations, questions the documents can't answer, and instructions planted in documents. By hand only: about 40 free Groq answers, paced over half an hour. The report lands in `packages/eval/reports`. `EVAL_ONLY=injection` asks only about the planted files (7 answers, a few minutes); `EVAL_RESCORE=reports/<name>.json` scores a saved run again after the labels change, asking nothing |
| `pnpm --filter @nexus/eval eval:agent` | The agent: labelled tasks sent to the running app (`pnpm dev`): one tool, several steps, approval, no tool, instructions planted in what the tools read, and follow-ups. Each is scored on success, tool choice, steps and cost. It also measures offline which tools the classifier offers for labelled messages, on the set its patterns were tuned on and on a held-out set. By hand only: about 46 messages, mostly to Groq's free plan, paced over about half an hour. The reports land in `packages/eval/reports`. `EVAL_ONLY=<kinds or task ids>` runs some of the tasks; `EVAL_RESCORE=reports/<name>.json` scores a saved run again, asking nothing |
| `pnpm --filter @nexus/eval eval:research` | Research answers from the running app (`pnpm dev`), with Research on: addresses the answer gives that no search or read showed (there should be none), citations, facts, and, with `EVAL_WEB=planted` and the API started with `--var WEB_SEARCH:scripted`, pages with instructions planted in them. By hand only: 8 questions on the real web (Wikipedia) or 6 on the planted pages, each about three model requests; once Groq's tokens a minute or its 100 requests a day run out, answers go to Workers AI (about 300 neurons each, of the day's 10,000). The report lands in `packages/eval/reports` |
| `pnpm db:test` | pgTAP tests of the schema, Row Level Security and database functions |
| `pnpm db:lint` | Schema lint plus Supabase's security and performance advisors; fails on any warning |
| `pnpm db:types` | Regenerates `apps/api/src/db/database.types.ts` from the local database |
| `pnpm format` | Apply Prettier |

CI (`.github/workflows/ci.yml`) runs all of the above except the two live checks and the three evaluations on Linux, plus a gitleaks secret scan,
and fails if the generated database types differ from the committed ones.

## Repository layout

```
apps/web         Next.js static export (UI)
apps/api         Cloudflare Worker: serves apps/web/out and the API under /api/*
packages/shared  Zod contracts shared by UI and API (errors, health, SSE events, chats,
                 models, usage, memories)
packages/core    Runtime-agnostic domain logic (errors, tracing, the chat-model interface,
                 context builder, message tree, model registry, router, circuit breaker,
                 quota, embeddings, memory policy and ranking)
packages/eval    Evaluation datasets, scoring and reports (runs call real models by hand)
supabase/        Local stack config, migrations, seed and pgTAP tests
scripts/         Local set-up helpers (signing key, settings files)
e2e/             Playwright end-to-end tests
spikes/runtime   Phase 1 measurement Worker (throwaway)
docs/            Architecture and planning documents
```

## Secrets and configuration

- Never commit secrets. Local Worker secrets live in `apps/api/.dev.vars` (git-ignored, written
  by `pnpm dev:env`; the names are listed in `apps/api/.dev.vars.example`).
- Only `NEXT_PUBLIC_*` variables reach the browser; they must never hold secrets. The web build
  refuses to finish if a public variable's name looks like a secret, or if a Supabase secret
  key or a private key turns up anywhere in its output.
- Only the Worker holds the Supabase secret key, and only `apps/api/src/db/system-db.ts` may
  read it (enforced by ESLint).
- Usage metrics are off for this project: Wrangler through `send_metrics: false`, Next.js
  through `NEXT_TELEMETRY_DISABLED` in `apps/web/.env.development` and `.env.production`.

## Licence

All rights reserved: the code is public to read, not to reuse. See [LICENSE](LICENSE).

## Cost safety

Every service runs on a free plan, and no account should ever have a payment method: free
limits then fail closed instead of billing. See
[docs/FREE_TIER_MATRIX.md](docs/FREE_TIER_MATRIX.md) §7 for the checklist.
