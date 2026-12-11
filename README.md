# NEXUS AI

A multi-model AI assistant with memory, document understanding and cited web research,
built to run entirely on free tiers. The UI is a static Next.js export served by a single
Cloudflare Worker, which also serves the API under `/api/*`. Accounts, sign-in and data live
in Supabase (Postgres with Row Level Security).

**Status:** Phase 3 (chat engine) is complete; Phase 4 (model providers) is next. See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)
for progress and [docs/](docs/) for the architecture, stack, free-tier limits, database
design, security model, UI design and roadmap.

## Requirements

- Node.js 24 or newer
- pnpm 12 (the exact version is pinned in `package.json` → `packageManager`)
- Git
- Docker (Docker Desktop on Windows and macOS), for the local Supabase stack

Later phases can also use Ollama (optional).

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
- `pnpm dev:env` also picks the chat model. If your user account has a `GROQ_API_KEY`
  environment variable, it copies that key into `.dev.vars`, and answers come from Groq (see
  [Real answers locally](#real-answers-locally-groq)). Otherwise it sets
  `CHAT_MODEL=scripted`: an offline test model that answers predictably and calls no AI
  provider.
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
model, `[[slow]]`, `[[fail]]`, `[[cut]]`, `[[busy]]`, `[[long]]` and `[[markdown]]` change how
it answers (`apps/api/src/providers/scripted.ts`).

### Real answers locally (Groq)

Groq's free plan needs no payment method; never add one, so its limits stop requests instead
of billing.

1. Sign in at https://console.groq.com, open **API Keys** (https://console.groq.com/keys),
   choose **Create API Key** and name it `NEXUS AI (local)`. Groq shows the key only once.
2. Store it as an environment variable of your user account named `GROQ_API_KEY`, never in a
   file in this repository.
3. Close and reopen your terminal (or the editor it runs in), then run `pnpm dev:env` and
   restart `pnpm dev`.

`pnpm e2e:live` then checks the whole chain against Groq. It runs the production build on
port 8788 and sends three small requests: a streamed answer, its title, and a follow-up that
needs the history. It checks what was streamed, saved and shown. It is run by hand, never in
CI.

The key stays in the Worker: the browser never sees it. If it is ever exposed, delete it in
the Groq console and create a new one.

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
| `pnpm e2e` | Playwright against the production build on desktop and mobile, with axe accessibility checks (needs the local stack) |
| `pnpm e2e:live` | The live check against Groq (needs your `GROQ_API_KEY`; by hand only, three free requests a run) |
| `pnpm db:test` | pgTAP tests of the schema, Row Level Security and database functions |
| `pnpm db:lint` | Schema lint plus Supabase's security and performance advisors; fails on any warning |
| `pnpm db:types` | Regenerates `apps/api/src/db/database.types.ts` from the local database |
| `pnpm format` | Apply Prettier |

CI (`.github/workflows/ci.yml`) runs all of the above except `pnpm e2e:live` on Linux, plus a gitleaks secret scan,
and fails if the generated database types differ from the committed ones.

## Repository layout

```
apps/web         Next.js static export (UI)
apps/api         Cloudflare Worker: serves apps/web/out and the API under /api/*
packages/shared  Zod contracts shared by UI and API (errors, health, SSE events, chats)
packages/core    Runtime-agnostic domain logic (errors, tracing, the chat-model interface,
                 context builder, message tree)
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

## Cost safety

Every service runs on a free plan, and no account should ever have a payment method: free
limits then fail closed instead of billing. See
[docs/FREE_TIER_MATRIX.md](docs/FREE_TIER_MATRIX.md) §7 for the checklist.
