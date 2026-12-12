import { ChatModelError, EMBEDDING_STANDARD, hashEmbedding } from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  embedderFor,
  offlineEmbedder,
  OFFLINE_EMBEDDING_ID,
  workersAiEmbedder,
} from '../src/providers/embeddings';
import type { WorkersAiBinding } from '../src/providers/workers-ai';

const DIMENSIONS = EMBEDDING_STANDARD.dimensions;

interface Run {
  readonly model: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
}

/** A vector of the standard size pointing along `axis`, scaled by `scale`. */
const axis = (index: number, scale = 1) =>
  Array.from({ length: DIMENSIONS }, (_, position) => (position === index ? scale : 0));

/** Answers like Workers AI: one vector per input, out of order, with usage. */
function binding(answer?: (inputs: readonly string[]) => unknown) {
  const runs: Run[] = [];
  const ai: WorkersAiBinding = {
    run(model, inputs, options) {
      runs.push({ model, inputs, signal: options.signal });
      const texts = inputs.input as string[];
      return Promise.resolve(
        answer
          ? answer(texts)
          : {
              object: 'list',
              data: texts
                .map((_, index) => ({ object: 'embedding', index, embedding: axis(index, 2) }))
                .reverse(),
              usage: { prompt_tokens: 7 * texts.length, neurons: 0.001 * texts.length },
            },
      );
    },
  };
  return { ai, runs };
}

const failure = (run: () => Promise<unknown>) =>
  run().then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) => error as ChatModelError,
  );

describe('workersAiEmbedder', () => {
  it("asks EmbeddingGemma 2 for 512 dimensions, with the model's prefixes", async () => {
    const { ai, runs } = binding();
    const embedder = workersAiEmbedder(ai);

    const result = await embedder.embed(['what do I drink?'], 'query');
    await embedder.embed(['I like green tea'], 'document');

    expect(embedder.id).toBe('embeddinggemma-2@512');
    expect(runs.map((run) => [run.model, run.inputs])).toEqual([
      [
        '@cf/google/embeddinggemma-2',
        { input: ['task: search result | query: what do I drink?'], dimensions: 512 },
      ],
      [
        '@cf/google/embeddinggemma-2',
        { input: ['title: none | text: I like green tea'], dimensions: 512 },
      ],
    ]);
    expect(result).toEqual({ vectors: [axis(0)], tokens: 7, neurons: 0.001 });
  });

  it('keeps the order of the texts, in batches of 32, and adds up the usage', async () => {
    const { ai, runs } = binding();
    const texts = Array.from({ length: 40 }, (_, index) => `memory ${String(index)}`);

    const result = await workersAiEmbedder(ai).embed(texts, 'document');

    expect(runs.map((run) => (run.inputs.input as string[]).length)).toEqual([32, 8]);
    expect(result.vectors[0]).toEqual(axis(0));
    expect(result.vectors[31]).toEqual(axis(31));
    expect(result.vectors[32]).toEqual(axis(0));
    expect(result.tokens).toBe(7 * 40);
    expect(result.neurons).toBeCloseTo(0.04);
  });

  it('estimates the usage when Workers AI leaves it out, and makes no call for no texts', async () => {
    const { ai, runs } = binding((texts) => ({
      data: texts.map((_, index) => ({ index, embedding: axis(index) })),
    }));
    const embedder = workersAiEmbedder(ai);

    const result = await embedder.embed(['I like green tea'], 'document');
    expect(result.tokens).toBeGreaterThan(0);
    expect(result.neurons).toBeCloseTo((result.tokens * 154) / 1_000_000);

    expect(await embedder.embed([], 'query')).toEqual({ vectors: [], tokens: 0, neurons: 0 });
    expect(runs).toHaveLength(1);
  });

  it.each([
    ['too few vectors', () => ({ data: [] })],
    ['the wrong size', () => ({ data: [{ index: 0, embedding: [1, 0, 0] }] })],
    ['a number that is not one', () => ({ data: [{ index: 0, embedding: axis(0, Number.NaN) }] })],
    ['a gap in the indexes', () => ({ data: [{ index: 1, embedding: axis(0) }] })],
    ['something else entirely', () => 'not embeddings'],
  ])('refuses %s', async (_case, answer) => {
    const { ai } = binding(answer);
    const error = await failure(() => workersAiEmbedder(ai).embed(['tea'], 'query'));
    expect(error).toBeInstanceOf(ChatModelError);
    expect(error.code).toBe('bad_response');
  });

  it("explains Workers AI's own errors", async () => {
    const failing = (message: string): WorkersAiBinding => ({
      run: () => Promise.reject(new Error(message)),
    });
    const now = () => Date.parse('2026-12-12T22:00:00.000Z');

    const used = await failure(() =>
      workersAiEmbedder(failing('3036: daily free allocation exceeded'), { now }).embed(
        ['tea'],
        'query',
      ),
    );
    expect(used).toMatchObject({ code: 'rate_limited', retryAfterMs: 2 * 3_600_000 });

    const busy = await failure(() =>
      workersAiEmbedder(failing('3040: out of capacity')).embed(['tea'], 'query'),
    );
    expect(busy.code).toBe('unavailable');
  });

  it('gives up after its time limit, and stops when the caller stops', async () => {
    const never: WorkersAiBinding = {
      run: (_model, _inputs, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason as Error);
          });
        }),
    };

    const slow = await failure(() =>
      workersAiEmbedder(never, { timeoutMs: 20 }).embed(['tea'], 'query'),
    );
    expect(slow.code).toBe('timeout');

    const stop = new AbortController();
    const stopped = failure(() =>
      workersAiEmbedder(never, { timeoutMs: 60_000 }).embed(['tea'], 'query', stop.signal),
    );
    stop.abort();
    expect((await stopped).code).toBe('cancelled');
  });
});

describe('offlineEmbedder', () => {
  it('embeds the texts as written, without calling anything', async () => {
    const embedder = offlineEmbedder();
    const result = await embedder.embed(['My favourite colour is teal'], 'document');

    expect(embedder.id).toBe(OFFLINE_EMBEDDING_ID);
    expect(result.vectors).toEqual([hashEmbedding('My favourite colour is teal')]);
    expect(result.neurons).toBe(0);
    expect(result.tokens).toBeGreaterThan(0);
  });
});

describe('embedderFor', () => {
  const settings = (overrides: Partial<Cloudflare.Env>): Cloudflare.Env => ({
    ...env,
    CHAT_MODEL: '',
    WORKERS_AI: 'off',
    ENVIRONMENT: 'production',
    ...overrides,
  });

  it('uses the offline stand-in with the offline chat models, outside production only', () => {
    for (const stage of ['development', 'test']) {
      expect(embedderFor(settings({ CHAT_MODEL: 'scripted', ENVIRONMENT: stage }))?.id).toBe(
        OFFLINE_EMBEDDING_ID,
      );
    }
    expect(() => embedderFor(settings({ CHAT_MODEL: 'scripted' }))).toThrow(/refused/);
  });

  it('uses Workers AI when its binding is on, and nothing when it is off', () => {
    expect(embedderFor(settings({ WORKERS_AI: 'on' }))?.id).toBe('embeddinggemma-2@512');
    expect(embedderFor(settings({}))).toBeUndefined();
  });
});
