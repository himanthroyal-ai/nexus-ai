import { DOCUMENT_LIMITS, type DocumentChunkInput } from '@nexus/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDocument } from '../src/documents';
import { apiJson, indexDocument, passageBatches, type ApiCall } from '../src/indexing';

const passage = (ordinal: number, content = `Passage ${String(ordinal)}.`): DocumentChunkInput => ({
  ordinal,
  content,
  tokenCount: 3,
  pageStart: null,
  pageEnd: null,
  headingPath: null,
  charStart: 0,
  charEnd: content.length,
});

const DOCUMENT_ID = '0b5d7a52-9a4e-4a8a-8f63-7c1e2f3a4b5c';
const document: CorpusDocument = {
  id: 'notes',
  file: 'notes.txt',
  create: {
    title: 'notes',
    filename: 'notes.txt',
    mimeType: 'text/plain',
    sizeBytes: 5,
    sha256: 'a'.repeat(64),
    parser: 'text',
    pageCount: null,
    language: 'en',
    ftsConfig: 'english',
    chunkCount: 3,
    tokenCount: 9,
  },
  passages: [passage(0), passage(1), passage(2)],
};

const documentRow = (status: string) => ({
  id: DOCUMENT_ID,
  title: 'notes',
  filename: 'notes.txt',
  mimeType: 'text/plain',
  sizeBytes: 5,
  status,
  error: null,
  pageCount: null,
  chunkCount: 3,
  tokenCount: 9,
  language: 'en',
  flaggedChunks: 0,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.useRealTimers();
});

describe('indexing the corpus through the API', () => {
  it('cuts passages into batches the API takes', () => {
    const many = Array.from({ length: DOCUMENT_LIMITS.chunkBatchSize + 3 }, (_, index) =>
      passage(index),
    );
    expect(passageBatches(many).map((batch) => batch.length)).toEqual([
      DOCUMENT_LIMITS.chunkBatchSize,
      3,
    ]);
    const big = 'x'.repeat(Math.floor(DOCUMENT_LIMITS.chunkBatchBytes / 2));
    expect(
      passageBatches([passage(0, big), passage(1, big), passage(2)]).map((batch) =>
        batch.map((item) => item.ordinal),
      ),
    ).toEqual([[0], [1, 2]]);
  });

  it('starts, sends the file, indexes the missing passages and completes, in that order', async () => {
    const calls: string[] = [];
    const api: ApiCall = (path, init = {}) => {
      calls.push(`${init.method ?? 'GET'} ${path}`);
      if (path === '/documents') {
        return Promise.resolve(
          json({
            document: documentRow('embedding'),
            outcome: 'resumed',
            stored: [1],
            upload: { url: 'https://storage.test/upload', contentType: 'text/plain' },
          }),
        );
      }
      if (path.endsWith('/chunks')) {
        const { chunks } = init.body as { chunks: DocumentChunkInput[] };
        calls.push(`  ${chunks.map((chunk) => String(chunk.ordinal)).join(',')}`);
        return Promise.resolve(json({ stored: 3 }));
      }
      return Promise.resolve(json(documentRow('ready')));
    };
    const send = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));

    await expect(indexDocument(api, document, new Uint8Array([1, 2, 3, 4, 5]), send)).resolves.toBe(
      DOCUMENT_ID,
    );
    expect(calls).toEqual([
      'POST /documents',
      `POST /documents/${DOCUMENT_ID}/chunks`,
      '  0,2',
      `POST /documents/${DOCUMENT_ID}/complete`,
    ]);
    expect(send).toHaveBeenCalledWith('https://storage.test/upload', {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: new Uint8Array([1, 2, 3, 4, 5]),
    });
  });

  it('stops at a document that is ready already', async () => {
    const api = vi.fn<ApiCall>(() =>
      Promise.resolve(
        json({ document: documentRow('ready'), outcome: 'exists', stored: [], upload: null }),
      ),
    );
    await expect(indexDocument(api, document, new Uint8Array(5))).resolves.toBe(DOCUMENT_ID);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('tries again when the API is busy, and gives up on other failures', async () => {
    vi.useFakeTimers();
    const busy = vi
      .fn<ApiCall>()
      .mockResolvedValueOnce(json({ error: { code: 'unavailable' } }, 503))
      .mockResolvedValueOnce(json({ stored: 3 }));
    const result = apiJson(busy, 'Indexing', '/documents/x/chunks', { method: 'POST' });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toEqual({ stored: 3 });

    const refused = vi.fn<ApiCall>(() => Promise.resolve(json({ error: 'no' }, 400)));
    await expect(apiJson(refused, 'Starting', '/documents')).rejects.toThrow(/Starting: 400/);
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
