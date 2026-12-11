# Runtime spike (Phase 1, throwaway)

This spike measured what the Cloudflare Workers **Free** plan really allows before we built on it. It ran on a real Free account on 2026-12-11, and both Workers were deleted the same day.
- **Full results:** `docs/FREE_TIER_MATRIX.md` §6.
- **Decision:** ADR-015 in `docs/ARCHITECTURE.md`.

## Outcome

**Streaming an answer through a Free Worker doesn't fit.**
- A 1K-token answer cost **39 ms** of CPU with one write per token, or **10–13 ms** with one write per network read, against a 10 ms limit.
- Cloudflare enforced the limit only some of the time. In one of three passes, most streams were cut off mid-answer while still returning HTTP 200.

**The same stream run inside a Durable Object fits.**
- The object used **26 ms** of CPU for 1K tokens, and **32–41 ms** for 4K tokens with batched writes.
- One object request ran **9.3 s** of CPU and completed, so the 10 ms limit doesn't apply to objects.
- Every answer arrived complete.
- The Worker relaying the object's stream used **0–1 ms**.

**Decision (ADR-015).** A `TurnRunner` Durable Object, one per conversation, runs each chat turn. The API Worker only authenticates, rate-limits and relays.

**Measured on the side:**
- ES256 JWT verification ≈ 1 ms.
- The Rate Limiting binding works on Free.
- EmbeddingGemma 2 handles batches of up to 64 passages: 5–6 ms of Worker CPU and 2.1–2.5 s of wall time for 64.

## What it measures

| Scenario | Question |
|---|---|
| `stream-1k`, `stream-4k` | CPU of a streamed 1K / 4K-token answer through our pipeline:<br>• parse the model's SSE;<br>• re-encode it as NEXUS `delta` events (`@nexus/shared`);<br>• stream it to the client.<br>The "model" is a second Worker that sends one token per chunk (worst case), and the pipeline makes one write per token. |
| `stream-1k-coalesce` | The same, with one write per network read instead of one per token. |
| `stream-1k-per5`, `stream-1k-per20`, `stream-4k-per5` | Batched writes, with the fake model packing 5 or 20 tokens into each chunk, as real providers often do. |
| `do-stream-1k`, `do-stream-4k`, `do-stream-4k-per5` | The candidate design: a Durable Object runs the stream pipeline, and the Worker only relays its response. |
| `jwt-1`, `jwt-10` | CPU of ES256 JWT verification with `jose`. The key is cached per isolate, as the API will cache Supabase's JWKS. |
| `do-ping` | Durable Object (SQLite) round trip: read and write one value. |
| `do-burn-*` | Does a Durable Object on Free get 10 ms of CPU or 30 s? The docs disagree. |
| `burn-*` | Where exactly the Worker's 10 ms CPU limit cuts in. |
| `ratelimit` | Does the Rate Limiting binding work on Free? With a limit of 5 per 10 s, expect some `false`. |
| `embed-*` | Workers AI EmbeddingGemma 2 at batch sizes 1, 8, 32 and 64: CPU, latency, errors. |
| `baseline` | Cost of a trivial request, for comparison. |

CPU time comes from `wrangler tail` (`cpuTime` per invocation), not from timers inside the Worker. Workers freeze the clock during CPU work.

## Cost safety

Everything runs inside the free allowances:
- about 120 requests;
- a few Workers AI embedding calls, a tiny fraction of the 10,000 free neurons a day;
- one Durable Object.

Nothing can be billed, because the account has **no payment method**: a paid-only feature fails instead.

## Run it again (needs a free Cloudflare account)

Wrangler needs a Cloudflare login. Use `wrangler login` (opens the browser) or a `CLOUDFLARE_API_TOKEN` environment variable made from Cloudflare's **Edit Cloudflare Workers** token template. Never paste a token into a command or a file.

From the repository root:

```sh
pnpm --filter @nexus/spike-runtime run deploy    # prints https://nexus-spike.<subdomain>.workers.dev
pnpm --filter @nexus/spike-runtime run drive https://nexus-spike.<subdomain>.workers.dev --gap=1000
pnpm --filter @nexus/spike-runtime run analyze   # Markdown table from the newest tail log
pnpm --filter @nexus/spike-runtime run cleanup   # deletes both Workers
```

Points to know:
- **Use `run`.** Without it, `pnpm --filter … deploy` calls pnpm's own `deploy` command, not this package's script.
- **`--gap=1000`** waits 1 s between requests. Live tail silently samples bursty traffic: at the default 150 ms gap it captured only about half of the invocations.
- **`--only=stream,do-stream`** runs only the scenarios whose label starts with one of these prefixes.
- **`drive … --local`** smoke-tests a local `wrangler dev` (`http://localhost:8787`) without tail.
- **`analyze results/tail-….jsonl`** summarizes an older capture.
- **The workers.dev subdomain.** If the account has none yet, wrangler registers one on the first deploy and picks the name itself; it can be renamed later in the dashboard (**Workers & Pages**). The first HTTPS requests can fail for about 90 s, until the certificate is issued.
- **Check the cleanup.** In the dashboard, **Workers & Pages** must no longer list `nexus-spike` or `nexus-spike-upstream`.

## Raw results

`results/` (git-ignored) holds the driver output and the tail captures of the 2026-12-11 runs.

Raw tail output contains request metadata: the client IP, approximate location, ISP and TLS fingerprints. The kept captures were reduced to the fields `analyze` reads (CPU, wall time, outcome, URL, status) and our own log lines.

Never commit a raw capture. Only aggregated numbers go into the docs.

## Local reference (no account needed)

```sh
pnpm --filter @nexus/spike-runtime run bench
```

This runs the same SSE pipeline and JWT verification in Node. Means on the development machine (Intel i7-14650HX, 2026-12-11):
- 1K tokens: **1.41 ms**;
- 4K tokens: **5.43 ms**;
- ES256 verify: **0.08 ms**.

These miss the per-write cost inside the Workers runtime, which is exactly what dominated on Cloudflare. That is why the spike had to run on the real platform.
