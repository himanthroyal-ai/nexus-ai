# NEXUS AI

A multi-model AI assistant with memory, document understanding and cited web research,
built to run entirely on free tiers. The UI is a static Next.js export served by a single
Cloudflare Worker, which also serves the API under `/api/*`.

**Status:** Phase 1 (project foundation). See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)
for progress and [docs/](docs/) for the architecture, stack, free-tier limits, database
design, security model, UI design and roadmap.

## Requirements

- Node.js 24 or newer
- pnpm 12 (the exact version is pinned in `package.json` → `packageManager`)
- Git

Later phases also use Docker (local Supabase) and, optionally, Ollama.

## Setup

```sh
pnpm install
pnpm exec playwright install chromium   # only needed for the end-to-end tests
```

## Develop

```sh
pnpm dev
```

- UI with hot reload: http://localhost:3100 (`next dev`)
- API: http://localhost:8787/api/v1/health (`wrangler dev`, the real Workers runtime)

In development the UI and API run on different ports, so the UI calls the API through
`NEXT_PUBLIC_API_ORIGIN` (see `apps/web/.env.development`) and the API allows that one origin
via CORS — in development only. In production both are served from the same origin.

To try the production build locally, exactly as Cloudflare serves it:

```sh
pnpm --filter @nexus/web build
pnpm --filter @nexus/api preview        # http://localhost:8787 serves the UI and the API
```

## Checks

| Command | What it runs |
|---|---|
| `pnpm check` | Type-check, lint, formatting check and unit tests |
| `pnpm test:coverage` | Unit tests with coverage (API tests run inside workerd) |
| `pnpm build` | Static export (with per-page CSP) + Worker dry-run bundle |
| `pnpm e2e` | Playwright against the production build on desktop and mobile, with axe accessibility checks |
| `pnpm format` | Apply Prettier |

CI (`.github/workflows/ci.yml`) runs all of the above on Linux, plus a gitleaks secret scan.

## Repository layout

```
apps/web         Next.js static export (UI)
apps/api         Cloudflare Worker: serves apps/web/out and the API under /api/*
packages/shared  Zod contracts shared by UI and API (errors, health, SSE events)
packages/core    Runtime-agnostic domain logic (errors, tracing)
e2e/             Playwright end-to-end tests
spikes/runtime   Phase 1 measurement Worker (throwaway)
docs/            Architecture and planning documents
```

## Secrets and configuration

- Never commit secrets. Local Worker secrets go in `apps/api/.dev.vars` (git-ignored; see
  `apps/api/.dev.vars.example`). Phase 1 needs none.
- Only `NEXT_PUBLIC_*` variables reach the browser; they must never hold secrets.
- Wrangler usage metrics are turned off for this project (`send_metrics: false`). To turn off
  Next.js telemetry on your machine: `pnpm --filter @nexus/web exec next telemetry disable`.

## Cost safety

Every service runs on a free plan, and no account should ever have a payment method: free
limits then fail closed instead of billing. See
[docs/FREE_TIER_MATRIX.md](docs/FREE_TIER_MATRIX.md) §7 for the checklist.
