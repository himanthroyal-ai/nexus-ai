import { DocumentProblemError } from '@nexus/core';
import {
  DOCUMENT_LIMITS,
  DOCUMENT_PROBLEMS,
  type DocumentChunkInput,
  type DocumentItem,
  type DocumentStart,
  type ErrorCode,
} from '@nexus/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import type { ParsedDocument } from '@/lib/documents/parse';
import { DocumentReaderError } from '@/lib/documents/read';
import {
  addDocument,
  addFailureMessage,
  addFraction,
  addLabel,
  BUSY_WAIT_MS,
  documentCreate,
  filenameFor,
  passageBatches,
  titleFor,
  UploadFailedError,
  waitFor,
  type AddDependencies,
  type AddProgress,
  type FileUploader,
} from '@/lib/documents/upload';

vi.mock('@/lib/auth', () => ({ authClient: () => ({}) }));

const ID = '00000000-0000-4000-8000-0000000000d1';
const UPLOAD_URL = 'https://project.supabase.co/storage/v1/object/upload/sign/documents/x?token=t';

const chunk = (ordinal: number, content = `Passage ${String(ordinal)}`) => ({
  ordinal,
  content,
  tokenCount: 3,
  pageStart: 1,
  pageEnd: 1,
  headingPath: null,
  charStart: ordinal * 20,
  charEnd: ordinal * 20 + content.length,
});

const parsed = (count = 3): ParsedDocument => ({
  type: 'application/pdf',
  sha256: 'ab'.repeat(32),
  parser: 'pdf.js 6.5.438',
  pageCount: 2,
  truncated: false,
  chunks: Array.from({ length: count }, (_, ordinal) => chunk(ordinal)),
  language: 'en',
  ftsConfig: 'english',
  tokenCount: count * 3,
  hiddenCharacters: 0,
  templateTokens: 0,
  flaggedChunks: 0,
});

const item = (fields: Partial<DocumentItem> = {}): DocumentItem => ({
  id: ID,
  title: 'Handbook',
  filename: 'Handbook.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 11,
  status: 'embedding',
  error: null,
  pageCount: 2,
  chunkCount: 3,
  tokenCount: 9,
  language: 'en',
  flaggedChunks: 0,
  createdAt: '2026-12-13T08:00:00.000Z',
  updatedAt: '2026-12-13T08:00:00.000Z',
  ...fields,
});

const start = (fields: Partial<DocumentStart> = {}): DocumentStart => ({
  document: item(),
  outcome: 'created',
  stored: [],
  upload: { url: UPLOAD_URL, contentType: 'application/pdf' },
  ...fields,
});

const file = () => new File(['%PDF-1.7 hi'], 'Handbook.pdf', { type: 'application/pdf' });

const apiError = (code: ErrorCode, status: number, retryable: boolean, message = 'No.') =>
  new ApiError(status, { code, message, traceId: 't'.repeat(32), retryable });

/** Fakes for every step, recording what was asked of them. */
function fakes(overrides: Partial<AddDependencies> = {}) {
  const indexed: number[][] = [];
  const waits: number[] = [];
  const uploads: { url: string; type: string }[] = [];
  const removed: string[] = [];
  const deps: AddDependencies = {
    read: vi.fn(
      (_file: File, options?: { onProgress?: (p: { done: number; total: number }) => void }) => {
        options?.onProgress?.({ done: 1, total: 2 });
        options?.onProgress?.({ done: 2, total: 2 });
        return Promise.resolve(parsed());
      },
    ),
    start: vi.fn(() => Promise.resolve(start())),
    index: vi.fn((_id: string, batch: readonly DocumentChunkInput[]) => {
      indexed.push(batch.map((passage) => passage.ordinal));
      return Promise.resolve(indexed.flat().length);
    }),
    complete: vi.fn(() => Promise.resolve(item({ status: 'ready' }))),
    remove: vi.fn((id: string) => {
      removed.push(id);
      return Promise.resolve();
    }),
    upload: vi.fn<FileUploader>((url, sent, type, options) => {
      uploads.push({ url, type });
      options.onProgress(sent.size);
      return Promise.resolve();
    }),
    wait: vi.fn((ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    }),
    ...overrides,
  };
  return { deps, indexed, waits, uploads, removed };
}

describe('what the server is told about a file', () => {
  it('titles a document by its file name, and keeps the name within the limits', () => {
    expect(titleFor('Member Handbook.pdf')).toBe('Member Handbook');
    expect(titleFor('.env')).toBe('.env');
    expect(titleFor(`${'x'.repeat(400)}.txt`)).toHaveLength(300);
    expect(filenameFor('notes.txt')).toBe('notes.txt');
    const long = filenameFor(`${'é'.repeat(300)}.markdown`);
    expect(long).toHaveLength(255);
    expect(long.endsWith('.markdown')).toBe(true);
  });

  it('describes the file as the browser read it', () => {
    expect(documentCreate(file(), parsed())).toEqual({
      title: 'Handbook',
      filename: 'Handbook.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 11,
      sha256: 'ab'.repeat(32),
      parser: 'pdf.js 6.5.438',
      pageCount: 2,
      language: 'en',
      ftsConfig: 'english',
      chunkCount: 3,
      tokenCount: 9,
    });
  });
});

describe('passageBatches', () => {
  it('sends at most 16 passages a batch, skipping those already saved', () => {
    const chunks = Array.from({ length: 40 }, (_, ordinal) => chunk(ordinal));
    const batches = passageBatches(chunks, new Set([0, 1, 2]));
    expect(batches.map((batch) => batch.length)).toEqual([16, 16, 5]);
    expect(batches[0]?.[0]?.ordinal).toBe(3);
  });

  it('sends fewer long passages, within the bytes a request may carry', () => {
    const long = 'é'.repeat(DOCUMENT_LIMITS.maxChunkChars);
    const chunks = Array.from({ length: 16 }, (_, ordinal) => chunk(ordinal, long));
    const batches = passageBatches(chunks);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      const bytes = new TextEncoder().encode(JSON.stringify({ chunks: batch })).length;
      expect(bytes).toBeLessThanOrEqual(DOCUMENT_LIMITS.chunkBatchBytes);
    }
    expect(batches.flat()).toHaveLength(16);
  });
});

describe('addDocument', () => {
  it('reads, starts, uploads while indexing in batches, then finishes', async () => {
    const { deps, indexed, uploads } = fakes();
    const progress: AddProgress[] = [];
    const outcome = await addDocument(file(), {
      dependencies: deps,
      onProgress: (step) => progress.push(step),
    });

    expect(outcome).toEqual({ kind: 'ready', document: item({ status: 'ready' }), existed: false });
    expect(deps.start).toHaveBeenCalledWith(documentCreate(file(), parsed()), expect.anything());
    expect(uploads).toEqual([{ url: UPLOAD_URL, type: 'application/pdf' }]);
    expect(indexed).toEqual([[0, 1, 2]]);
    expect(deps.complete).toHaveBeenCalledWith(ID, expect.anything());
    expect(progress.map((step) => step.stage)).toEqual([
      'reading',
      'reading',
      'starting',
      'indexing',
      'indexing',
      'indexing',
      'finishing',
    ]);
    expect(progress.at(-2)).toEqual({
      stage: 'indexing',
      indexed: 3,
      total: 3,
      uploaded: 11,
      size: 11,
    });
  });

  it('sends nothing more for a file added before', async () => {
    const ready = item({ status: 'ready' });
    const { deps } = fakes({
      start: vi.fn(() =>
        Promise.resolve(
          start({ document: ready, outcome: 'exists', stored: [0, 1, 2], upload: null }),
        ),
      ),
    });

    expect(await addDocument(file(), { dependencies: deps })).toEqual({
      kind: 'ready',
      document: ready,
      existed: true,
    });
    expect(deps.index).not.toHaveBeenCalled();
    expect(deps.upload).not.toHaveBeenCalled();
    expect(deps.complete).not.toHaveBeenCalled();
  });

  it('resumes: only the passages still missing, and no file when it arrived', async () => {
    const { deps, indexed } = fakes({
      start: vi.fn(() =>
        Promise.resolve(start({ outcome: 'resumed', stored: [0, 1], upload: null })),
      ),
    });

    await addDocument(file(), { dependencies: deps });
    expect(indexed).toEqual([[2]]);
    expect(deps.upload).not.toHaveBeenCalled();
  });

  it('waits while another batch holds the document, then tries again', async () => {
    const busy = apiError('conflict', 409, true);
    let calls = 0;
    const { deps, waits } = fakes({
      index: vi.fn(() => {
        calls += 1;
        return calls <= 2 ? Promise.reject(busy) : Promise.resolve(3);
      }),
    });

    await addDocument(file(), { dependencies: deps });
    expect(waits).toEqual([BUSY_WAIT_MS, BUSY_WAIT_MS]);
  });

  it('tries a failed batch three more times, then keeps the document to resume', async () => {
    const { deps, waits, removed } = fakes({
      index: vi.fn(() => Promise.reject(apiError('provider_unavailable', 503, true))),
    });

    await expect(addDocument(file(), { dependencies: deps })).rejects.toBeInstanceOf(ApiError);
    expect(deps.index).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([2_000, 4_000, 8_000]);
    expect(removed).toEqual([]);
    expect(deps.complete).not.toHaveBeenCalled();
  });

  it('pauses when the free allowance runs out, letting the file finish uploading', async () => {
    const quota = apiError('quota_exhausted', 429, true, 'Used up for today.');
    const { deps, uploads, removed } = fakes({
      index: vi.fn(() => Promise.reject(quota)),
    });

    expect(await addDocument(file(), { dependencies: deps })).toEqual({
      kind: 'paused',
      document: item(),
      reason: 'Used up for today.',
    });
    expect(deps.index).toHaveBeenCalledTimes(1);
    expect(uploads).toHaveLength(1);
    expect(removed).toEqual([]);
  });

  it('stops indexing when the file can’t be uploaded', async () => {
    let releaseIndex: () => void = () => undefined;
    const { deps } = fakes({
      upload: vi.fn(() => Promise.reject(new UploadFailedError(0))),
      index: vi.fn(
        (_id: string, _batch: readonly DocumentChunkInput[], options?: { signal?: AbortSignal }) =>
          new Promise<number>((resolve, reject) => {
            releaseIndex = () => {
              resolve(3);
            };
            options?.signal?.addEventListener('abort', () => {
              reject(new Error('Stopped'));
            });
          }),
      ),
    });

    await expect(addDocument(file(), { dependencies: deps })).rejects.toBeInstanceOf(
      UploadFailedError,
    );
    releaseIndex();
    expect(deps.complete).not.toHaveBeenCalled();
  });

  it('deletes a cancelled document, so it doesn’t count against the limits', async () => {
    const controller = new AbortController();
    const { deps, removed } = fakes({
      index: vi.fn(() => {
        controller.abort(new DOMException('Cancelled.', 'AbortError'));
        return Promise.reject(new DOMException('Cancelled.', 'AbortError'));
      }),
    });

    await expect(
      addDocument(file(), { dependencies: deps, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(removed).toEqual([ID]);
  });

  it('refuses a file with no passages before telling the server', async () => {
    const { deps } = fakes({ read: vi.fn(() => Promise.resolve(parsed(0))) });

    await expect(addDocument(file(), { dependencies: deps })).rejects.toBeInstanceOf(
      DocumentProblemError,
    );
    expect(deps.start).not.toHaveBeenCalled();
  });
});

describe('what adding a file says', () => {
  it('explains each failure in words the person can act on', () => {
    expect(addFailureMessage(new DocumentProblemError('archive'))).toBe(DOCUMENT_PROBLEMS.archive);
    expect(addFailureMessage(apiError('conflict', 409, false, 'Delete one.'))).toBe('Delete one.');
    expect(addFailureMessage(new UploadFailedError(500))).toMatch(/couldn’t be uploaded/);
    expect(addFailureMessage(new DocumentReaderError())).toMatch(/Reload the page/);
    expect(addFailureMessage(new DOMException('Late.', 'TimeoutError'))).toMatch(/too long/);
    expect(addFailureMessage(new Error('?'))).toMatch(/couldn’t be added/);
  });

  it('measures progress across reading, indexing and uploading, and finishing', () => {
    expect(addFraction({ stage: 'reading', done: 1, total: 2 })).toBeCloseTo(0.125);
    expect(addFraction({ stage: 'starting' })).toBe(0.25);
    // The slower of the two: passages indexed or bytes uploaded.
    expect(addFraction({ stage: 'indexing', indexed: 10, total: 10, uploaded: 0, size: 100 })).toBe(
      0.25,
    );
    expect(
      addFraction({ stage: 'indexing', indexed: 5, total: 10, uploaded: 0, size: 0 }),
    ).toBeCloseTo(0.6);
    expect(addFraction({ stage: 'finishing' })).toBe(0.95);
    expect(addLabel({ stage: 'reading', done: 3, total: 12 })).toBe('Reading page 3 of 12');
    expect(addLabel({ stage: 'reading', done: 1, total: 1 })).toBe('Reading the file');
    expect(addLabel({ stage: 'indexing', indexed: 32, total: 140, uploaded: 0, size: 0 })).toBe(
      'Indexing 32 of 140 passages',
    );
    expect(addLabel({ stage: 'finishing' })).toBe('Checking the file');
  });

  it('waits for the time asked, unless cancelled first', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const waited = waitFor(1_000, controller.signal);
      vi.advanceTimersByTime(1_000);
      await expect(waited).resolves.toBeUndefined();

      const cut = waitFor(1_000, controller.signal);
      controller.abort(new DOMException('Stop.', 'AbortError'));
      await expect(cut).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      vi.useRealTimers();
    }
  });
});
