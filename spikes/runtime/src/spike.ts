import { createSseParser, encodeSseEvent } from '@nexus/shared';
import { DurableObject } from 'cloudflare:workers';
import { importJWK, jwtVerify, type JWK } from 'jose';
import { burn } from './burn';

const EMBEDDING_MODEL = '@cf/google/embeddinggemma-2';

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

function intParam(url: URL, name: string, fallback: number, max: number): number {
  const value = Number(url.searchParams.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), 0), max) : fallback;
}

/** SQLite-backed Durable Object: round-trip cost and whether Free gives it more CPU. */
export class SpikeObject extends DurableObject<Env> {
  async ping(): Promise<number> {
    const count = ((await this.ctx.storage.get<number>('count')) ?? 0) + 1;
    await this.ctx.storage.put('count', count);
    return count;
  }

  // Called through fetch (not RPC) so each tail event carries the URL and its label.
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // The candidate design for chat turns: the object does the stream work, the Worker relays.
    if (url.pathname === '/do/stream') {
      return streamFromParams(
        this.env,
        (promise) => {
          this.ctx.waitUntil(promise);
        },
        url,
      );
    }
    return json({ result: burn(intParam(url, 'iters', 0, 2_000_000_000)) });
  }
}

function streamFromParams(
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
  url: URL,
): Promise<Response> {
  return streamTurn(
    env,
    waitUntil,
    intParam(url, 'tokens', 1000, 8000),
    Math.max(1, intParam(url, 'per', 1, 50)),
    url.searchParams.get('coalesce') === '1',
  );
}

/**
 * Upstream model SSE → our SSE `delta` events, exactly the work a chat turn does.
 * `per`: events the fake model packs into each network chunk. `coalesce`: write all deltas
 * parsed from one read as a single chunk instead of one write per delta.
 */
async function streamTurn(
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
  tokens: number,
  per: number,
  coalesce: boolean,
): Promise<Response> {
  const upstream = await env.UPSTREAM.fetch(
    `https://upstream.internal/v1/chat/completions?tokens=${String(tokens)}&per=${String(per)}`,
  );
  if (!upstream.ok || !upstream.body)
    return json({ error: `upstream ${String(upstream.status)}` }, 502);
  const body = upstream.body;

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  const pump = async () => {
    const decoder = new TextDecoder();
    let lastWrite: Promise<void> = Promise.resolve();
    let pending = '';
    let reads = 0;
    let writes = 0;
    const parser = createSseParser((message) => {
      if (message.data === '[DONE]') return;
      const chunk = JSON.parse(message.data) as { choices?: { delta?: { content?: string } }[] };
      const text = chunk.choices?.[0]?.delta?.content;
      if (!text) return;
      const event = encodeSseEvent({ type: 'delta', text });
      if (coalesce) {
        pending += event;
      } else {
        lastWrite = writer.write(encoder.encode(event));
        writes++;
      }
    });
    try {
      for await (const bytes of body) {
        reads++;
        parser.push(decoder.decode(bytes, { stream: true }));
        if (pending) {
          lastWrite = writer.write(encoder.encode(pending));
          pending = '';
          writes++;
        }
        await lastWrite;
      }
      parser.push(decoder.decode());
      await writer.write(
        encoder.encode(pending + encodeSseEvent({ type: 'done', status: 'complete' })),
      );
      await writer.close();
      console.log(
        `stream tokens=${String(tokens)} per=${String(per)} reads=${String(reads)} writes=${String(writes + 1)}`,
      );
    } catch (error) {
      await writer.abort(error);
    }
  };
  waitUntil(pump());

  return new Response(readable, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
  });
}

// Public keys arrive with the request (the driver makes a fresh key pair per run), cached per
// isolate the way the real API will cache Supabase's JWKS.
const keyCache = new Map<string, CryptoKey>();

async function verifyJwt(request: Request, times: number): Promise<Response> {
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
  const jwkHeader = request.headers.get('x-spike-jwk');
  if (!token || !jwkHeader) return json({ error: 'missing token or key' }, 400);

  let key = keyCache.get(jwkHeader);
  const keyWasCached = key !== undefined;
  if (!key) {
    key = (await importJWK(JSON.parse(decodeURIComponent(jwkHeader)) as JWK, 'ES256')) as CryptoKey;
    keyCache.set(jwkHeader, key);
  }
  for (let i = 0; i < times; i++) {
    await jwtVerify(token, key, {
      issuer: 'nexus-spike',
      audience: 'nexus',
      algorithms: ['ES256'],
    });
  }
  return json({ verified: times, keyWasCached });
}

async function embed(env: Env, batch: number): Promise<Response> {
  // EmbeddingGemma expects a task prefix; documents use "title: … | text: …".
  const input = Array.from(
    { length: batch },
    (_, i) =>
      `title: none | text: Passage ${String(i)}: NEXUS AI splits documents into chunks of a ` +
      'few hundred tokens, embeds each chunk and stores the vectors in Postgres for hybrid retrieval.',
  );
  const run = env.AI.run.bind(env.AI) as (model: string, input: unknown) => Promise<unknown>;
  try {
    // OpenAI-style request and response; 512 dimensions as planned (Matryoshka truncation).
    const output = (await run(EMBEDDING_MODEL, { input, dimensions: 512 })) as {
      data?: { embedding?: number[] }[];
      usage?: { total_tokens?: number };
    };
    return json({
      batch,
      vectors: output.data?.length ?? null,
      dimensions: output.data?.[0]?.embedding?.length ?? null,
      tokens: output.usage?.total_tokens ?? null,
    });
  } catch (error) {
    return json({ batch, error: error instanceof Error ? error.message : String(error) }, 502);
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/baseline':
        return json({ ok: true });
      case '/burn':
        return json({ result: burn(intParam(url, 'iters', 0, 2_000_000_000)) });
      case '/stream':
        return streamFromParams(
          env,
          (promise) => {
            ctx.waitUntil(promise);
          },
          url,
        );
      case '/do/stream': {
        // Pass-through: the Worker only relays the object's stream, no per-chunk JavaScript.
        const stub = env.SPIKE_DO.get(env.SPIKE_DO.idFromName('stream'));
        return stub.fetch(request);
      }
      case '/jwt':
        return verifyJwt(request, intParam(url, 'n', 1, 100));
      case '/do/ping': {
        const stub = env.SPIKE_DO.get(env.SPIKE_DO.idFromName('spike'));
        return json({ count: await stub.ping() });
      }
      case '/do/burn': {
        const stub = env.SPIKE_DO.get(env.SPIKE_DO.idFromName('spike'));
        return stub.fetch(request);
      }
      case '/ratelimit': {
        const { success } = await env.LIMITER.limit({ key: 'spike' });
        return json({ success });
      }
      case '/embed':
        return embed(env, intParam(url, 'batch', 1, 100));
      default:
        return json({ error: 'not found' }, 404);
    }
  },
} satisfies ExportedHandler<Env>;
