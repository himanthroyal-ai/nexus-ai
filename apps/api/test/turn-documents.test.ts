import { ChatModelError, type FoundPassage, type Reranker } from '@nexus/core';
import { describe, expect, it, vi } from 'vitest';
import type { DocumentSearch } from '../src/db/turn-repo';
import { findPassages, judgePassages, rerankQuery } from '../src/turn/documents';

const TRACE_ID = 'c'.repeat(32);

const passage = (overrides: Partial<FoundPassage> = {}): FoundPassage => ({
  chunkId: 'chunk-hours',
  documentId: 'doc-handbook',
  documentTitle: 'Handbook',
  mimeType: 'application/pdf',
  language: 'en',
  ordinal: 0,
  content: 'The library opens at 9 am on weekdays.',
  headingPath: 'Hours',
  pageStart: 2,
  pageEnd: 2,
  flagged: false,
  similarity: null,
  ...overrides,
});

const SEARCH: DocumentSearch = {
  text: 'When does the library open?',
  scope: { scope: 'all' },
  count: 20,
};

/** A reranker that answers with `scores`, or fails with `error`, and keeps what it was asked. */
function reranker(answer: readonly number[] | Error) {
  const asked: { query: string; passages: readonly string[] }[] = [];
  const model: Reranker = {
    id: 'test-reranker',
    provider: 'workers-ai',
    rerank(query, passages) {
      asked.push({ query, passages });
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve({ scores: answer, tokens: 1_536, neurons: 0.43 });
    },
  };
  return { model, asked };
}

const clock = () => {
  let now = 1_000;
  return () => (now += 250);
};

const logged = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((entry) => JSON.stringify(entry[0]));

describe('findPassages', () => {
  it('returns what the search found, with a time limit', async () => {
    const calls: [DocumentSearch, AbortSignal | undefined][] = [];
    const found = await findPassages(
      {
        searchDocuments(search, signal) {
          calls.push([search, signal]);
          return Promise.resolve([passage()]);
        },
      },
      SEARCH,
      TRACE_ID,
    );

    expect(found).toEqual([passage()]);
    expect(calls[0]?.[0]).toBe(SEARCH);
    expect(calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  });

  it('never fails: a failed search finds nothing to use, and the log says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const found = await findPassages(
      { searchDocuments: () => Promise.reject(new Error('canceling statement')) },
      SEARCH,
      TRACE_ID,
    );

    expect(found).toBeUndefined();
    expect(logged(warn).some((line) => line.includes('document_search_failed'))).toBe(true);
  });
});

describe('rerankQuery', () => {
  it('keeps a short message whole, and the start and end of a long one', () => {
    expect(rerankQuery('  When does it open?  ')).toBe('When does it open?');
    const long = `${'a'.repeat(600)} When does the library open on Sundays?`;
    const query = rerankQuery(long);
    expect(query.startsWith('a'.repeat(200))).toBe(true);
    expect(query.endsWith('When does the library open on Sundays?')).toBe(true);
    expect(query).toContain(' … ');
    expect(query.length).toBeLessThan(510);
  });
});

describe('judgePassages', () => {
  const options = { traceId: TRACE_ID, embedded: true };

  it('says the documents could not be searched, or that none is ready', async () => {
    const { model, asked } = reranker([]);

    expect(await judgePassages(model, 'Hi', undefined, { ...options, now: clock() })).toEqual({
      outcome: 'unavailable',
      passages: [],
      found: 0,
    });
    expect(await judgePassages(model, 'Hi', [], { ...options, now: clock() })).toMatchObject({
      outcome: 'no_documents',
    });
    // Searched by words alone, nothing found means nothing matched.
    expect(
      await judgePassages(model, 'Hi', [], { ...options, embedded: false, now: clock() }),
    ).toMatchObject({ outcome: 'nothing_relevant', wordsOnly: true });
    expect(asked).toEqual([]);
  });

  it('orders passages by the reranker’s scores, keeping only those about the message', async () => {
    const found = [
      passage({ chunkId: 'fees', content: 'Late fees are 10 rupees.', headingPath: null }),
      passage({ chunkId: 'hours' }),
      passage({ chunkId: 'parking', content: 'Parking is behind the hall.', headingPath: null }),
    ];
    const { model, asked } = reranker([0.02, 0.97, 0.00004]);

    const result = await judgePassages(model, 'When does the library open?', found, {
      ...options,
      now: clock(),
    });

    expect(asked).toEqual([
      {
        query: 'When does the library open?',
        // With its heading first, which the reranker reads as part of the passage.
        passages: [
          'Late fees are 10 rupees.',
          'Hours\n\nThe library opens at 9 am on weekdays.',
          'Parking is behind the hall.',
        ],
      },
    ]);
    expect(result.outcome).toBe('found');
    expect(result.found).toBe(3);
    expect(result.passages.map((item) => [item.chunkId, item.rerankScore])).toEqual([
      ['hours', 0.97],
      ['fees', 0.02],
    ]);
    expect(result.call).toEqual({
      purpose: 'rerank',
      provider: 'workers-ai',
      model: 'test-reranker',
      inputTokens: 1_536,
      outputTokens: 0,
      latencyMs: 250,
      outcome: 'ok',
    });
  });

  it('finds nothing relevant when the reranker scores every passage as unrelated', async () => {
    const { model } = reranker([0.00004, 0.0001]);

    const result = await judgePassages(
      model,
      'Who won the match?',
      [passage(), passage({ chunkId: 'other' })],
      { ...options, now: clock() },
    );

    expect(result).toMatchObject({ outcome: 'nothing_relevant', passages: [], found: 2 });
  });

  it('keeps a passage close in meaning that the reranker scored low', async () => {
    const { model } = reranker([0.0002]);

    const result = await judgePassages(
      model,
      'Can I take the guide home?',
      [passage({ similarity: 0.71 })],
      { ...options, now: clock() },
    );

    expect(result.passages.map((item) => item.chunkId)).toEqual(['chunk-hours']);
  });

  it('keeps the search’s order when the reranker fails, and records the failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { model } = reranker(new ChatModelError('rate_limited', 'Used up', { status: 429 }));
    const found = [
      passage({ chunkId: 'first', similarity: 0.65 }),
      passage({ chunkId: 'far', similarity: 0.3 }),
      passage({ chunkId: 'second', similarity: 0.9 }),
    ];

    const result = await judgePassages(model, 'When does it open?', found, {
      ...options,
      now: clock(),
    });

    // Without scores, closeness in meaning decides what is relevant; the order stays.
    expect(result.passages.map((item) => item.chunkId)).toEqual(['first', 'second']);
    expect(result.call).toMatchObject({ outcome: 'rate_limited', inputTokens: 0, latencyMs: 250 });
    expect(logged(warn).some((line) => line.includes('rerank_skipped'))).toBe(true);
  });

  it('keeps every passage found by its words, with no reranker and no embedding', async () => {
    const result = await judgePassages(undefined, 'opening hours', [passage(), passage()], {
      traceId: TRACE_ID,
      embedded: false,
      now: clock(),
    });

    expect(result).toMatchObject({ outcome: 'found', found: 2, wordsOnly: true });
    expect(result.passages).toHaveLength(2);
    expect(result.call).toBeUndefined();
  });

  it('puts passages that read like instructions after all the others', async () => {
    const { model } = reranker([0.99, 0.5]);

    const result = await judgePassages(
      model,
      'When does it open?',
      [passage({ chunkId: 'odd', flagged: true }), passage({ chunkId: 'plain' })],
      { ...options, now: clock() },
    );

    expect(result.passages.map((item) => item.chunkId)).toEqual(['plain', 'odd']);
  });
});
