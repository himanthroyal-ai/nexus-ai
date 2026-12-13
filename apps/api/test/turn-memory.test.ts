import type { EmbeddingModel } from '@nexus/core';
import { describe, expect, it, vi } from 'vitest';
import { embedQuery } from '../src/turn/memory';

const TRACE_ID = 'b'.repeat(32);

function embedder(embed: EmbeddingModel['embed']): EmbeddingModel {
  return { id: 'test-embedding@512', provider: 'workers-ai', dimensions: 3, embed };
}

describe('embedQuery', () => {
  it("embeds the message as a query, and records the call's cost", async () => {
    const calls: unknown[][] = [];
    let clock = 100;
    const result = await embedQuery(
      embedder((...args) => {
        calls.push(args);
        return Promise.resolve({ vectors: [[0, 1, 0]], tokens: 9, neurons: 0.001 });
      }),
      'What do I like to drink?',
      TRACE_ID,
      { now: () => (clock += 40) },
    );

    expect(calls).toEqual([[['What do I like to drink?'], 'query', expect.any(AbortSignal)]]);
    expect(result).toEqual({
      vector: [0, 1, 0],
      model: 'test-embedding@512',
      call: {
        purpose: 'embed',
        provider: 'workers-ai',
        model: 'test-embedding@512',
        inputTokens: 9,
        outputTokens: 0,
        latencyMs: 40,
        outcome: 'ok',
      },
    });
  });

  it('goes on without the embedding when it fails, and says why in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await embedQuery(
      embedder(() => Promise.reject(new Error('Workers AI is down'))),
      'Hi',
      TRACE_ID,
    );

    expect(result).toBeUndefined();
    expect(warn.mock.calls.map((call) => JSON.stringify(call[0]))).toContainEqual(
      expect.stringContaining('query_embedding_failed'),
    );
  });

  it('waits as long as the turn says, then goes on without it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const slow = embedder(
      (_texts, _kind, signal) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({ vectors: [[0, 1, 0]], tokens: 1, neurons: 0 });
          }, 200);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          });
        }),
    );

    expect(await embedQuery(slow, 'Hi', TRACE_ID, { timeoutMs: 20 })).toBeUndefined();
    expect(await embedQuery(slow, 'Hi', TRACE_ID, { timeoutMs: 1_000 })).toMatchObject({
      vector: [0, 1, 0],
    });
  });
});
