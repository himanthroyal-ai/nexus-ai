import { overlapScore, RERANKER_STANDARD, type ChatModelError } from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  offlineReranker,
  OFFLINE_RERANKER_ID,
  rerankerFor,
  workersAiReranker,
} from '../src/providers/reranker';
import type { WorkersAiBinding } from '../src/providers/workers-ai';

interface Run {
  readonly model: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
}

/** Answers like Workers AI: one score per passage, best first, with what it cost. */
function binding(answer?: (contexts: readonly { text: string }[]) => unknown) {
  const runs: Run[] = [];
  const ai: WorkersAiBinding = {
    run(model, inputs, options) {
      runs.push({ model, inputs, signal: options.signal });
      const contexts = inputs.contexts as { text: string }[];
      return Promise.resolve(
        answer
          ? answer(contexts)
          : {
              response: contexts
                .map((_, id) => ({ id, score: 0.9 - id * 0.3 }))
                .sort((a, b) => b.score - a.score),
              meta: { cost_metric_value_1: 1_024, neurons: 0.29 },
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

describe('workersAiReranker', () => {
  it('asks the BGE reranker to score each passage against the question', async () => {
    const { ai, runs } = binding();
    const reranker = workersAiReranker(ai);

    const result = await reranker.rerank('When does it open?', ['Opens at 9.', 'Fees.']);

    expect(reranker).toMatchObject({ id: 'bge-reranker-base', provider: 'workers-ai' });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.model).toBe(RERANKER_STANDARD.model);
    expect(runs[0]?.inputs).toEqual({
      query: 'When does it open?',
      contexts: [{ text: 'Opens at 9.' }, { text: 'Fees.' }],
    });
    // The scores come back in the passages' order, whatever order Workers AI used.
    expect(result.scores.map((score) => Math.round(score * 10) / 10)).toEqual([0.9, 0.6]);
    expect(result).toMatchObject({ tokens: 1_024, neurons: 0.29 });
  });

  it('estimates the cost Workers AI leaves out, and calls nothing for nothing', async () => {
    const { ai, runs } = binding((contexts) => ({
      response: contexts.map((_, id) => ({ id, score: 0.5 })),
    }));
    const reranker = workersAiReranker(ai);

    const result = await reranker.rerank('tea', ['green tea', 'black tea', 'coffee']);
    expect(result.tokens).toBeGreaterThan(0);
    // Billed as every passage as long as the longest, with the question.
    expect(result.tokens % 3).toBe(0);
    expect(result.neurons).toBeCloseTo((result.tokens * 283) / 1_000_000, 6);

    expect(await reranker.rerank('tea', [])).toEqual({ scores: [], tokens: 0, neurons: 0 });
    expect(runs).toHaveLength(1);
  });

  it('refuses scores it cannot read, or that leave a passage out', async () => {
    const odd = await failure(() =>
      workersAiReranker(binding(() => ({ result: 'ok' })).ai).rerank('tea', ['green tea']),
    );
    expect(odd.code).toBe('bad_response');

    const partial = await failure(() =>
      workersAiReranker(binding(() => ({ response: [{ id: 0, score: 0.4 }] })).ai).rerank('tea', [
        'green tea',
        'black tea',
      ]),
    );
    expect(partial.code).toBe('bad_response');

    const outOfRange = await failure(() =>
      workersAiReranker(binding(() => ({ response: [{ id: 0, score: 7 }] })).ai).rerank('tea', [
        'green tea',
      ]),
    );
    expect(outOfRange.code).toBe('bad_response');
  });

  it("explains Workers AI's own errors", async () => {
    const failing = (message: string): WorkersAiBinding => ({
      run: () => Promise.reject(new Error(message)),
    });
    const now = () => Date.parse('2026-12-12T22:00:00.000Z');

    const used = await failure(() =>
      workersAiReranker(failing('3036: daily free allocation exceeded'), { now }).rerank('tea', [
        'green tea',
      ]),
    );
    expect(used).toMatchObject({ code: 'rate_limited', retryAfterMs: 2 * 3_600_000 });

    const busy = await failure(() =>
      workersAiReranker(failing('3040: out of capacity')).rerank('tea', ['green tea']),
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
      workersAiReranker(never, { timeoutMs: 20 }).rerank('tea', ['green tea']),
    );
    expect(slow.code).toBe('timeout');

    const stop = new AbortController();
    const stopped = failure(() =>
      workersAiReranker(never, { timeoutMs: 60_000 }).rerank('tea', ['green tea'], stop.signal),
    );
    stop.abort();
    expect((await stopped).code).toBe('cancelled');
  });
});

describe('offlineReranker', () => {
  it('scores the share of the question’s words each passage holds, calling nothing', async () => {
    const reranker = offlineReranker();
    const passages = ['The library opens at 9 am.', 'Late fees are 10 rupees.'];

    const result = await reranker.rerank('When does the library open?', passages);

    expect(reranker.id).toBe(OFFLINE_RERANKER_ID);
    expect(result.scores).toEqual(
      passages.map((text) => overlapScore('When does the library open?', text)),
    );
    expect(result.scores[0]).toBeGreaterThan(result.scores[1] ?? 1);
    expect(result.neurons).toBe(0);
  });
});

describe('rerankerFor', () => {
  const settings = (overrides: Partial<Cloudflare.Env>): Cloudflare.Env => ({
    ...env,
    CHAT_MODEL: '',
    WORKERS_AI: 'off',
    ENVIRONMENT: 'production',
    ...overrides,
  });

  it('uses the offline stand-in with the offline chat models, outside production only', () => {
    for (const stage of ['development', 'test']) {
      expect(rerankerFor(settings({ CHAT_MODEL: 'scripted', ENVIRONMENT: stage }))?.id).toBe(
        OFFLINE_RERANKER_ID,
      );
    }
    expect(() => rerankerFor(settings({ CHAT_MODEL: 'scripted' }))).toThrow(/refused/);
  });

  it('uses Workers AI when its binding is on, and nothing when it is off', () => {
    expect(rerankerFor(settings({ WORKERS_AI: 'on' }))?.id).toBe('bge-reranker-base');
    expect(rerankerFor(settings({}))).toBeUndefined();
  });
});
