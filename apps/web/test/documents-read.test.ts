import { DocumentProblemError } from '@nexus/core';
import type { DocumentProblem } from '@nexus/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedDocument, ParseRequest, ParseResponse } from '@/lib/documents/parse';
import { DocumentReaderError, READ_TIMEOUTS, readDocument } from '@/lib/documents/read';

/** Stands in for the document worker: records what the page sends, and answers when told. */
class FakeWorker {
  static created: FakeWorker[] = [];
  readonly url: URL;
  readonly options: WorkerOptions;
  readonly posted: { message: ParseRequest; transfer: Transferable[] }[] = [];
  terminated = false;
  onmessage: ((event: { data: ParseResponse }) => void) | null = null;
  onerror: ((event: { preventDefault: () => void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;

  constructor(url: URL, options: WorkerOptions) {
    this.url = url;
    this.options = options;
    FakeWorker.created.push(this);
  }

  postMessage(message: ParseRequest, transfer: Transferable[]) {
    this.posted.push({ message, transfer });
  }

  terminate() {
    this.terminated = true;
  }

  answer(data: ParseResponse) {
    this.onmessage?.({ data });
  }
}

const DOCUMENT = {
  type: 'text/plain',
  sha256: 'ab'.repeat(32),
  parser: 'text',
  pageCount: null,
  truncated: false,
  chunks: [],
  language: 'en',
  ftsConfig: 'english',
  tokenCount: 3,
  hiddenCharacters: 0,
  templateTokens: 0,
  flaggedChunks: 0,
} satisfies ParsedDocument;

const notes = () => new File(['Meeting notes'], 'notes.txt', { type: 'text/plain' });

async function started(): Promise<FakeWorker> {
  await vi.waitFor(() => {
    expect(FakeWorker.created).toHaveLength(1);
  });
  const [worker] = FakeWorker.created;
  if (!worker) throw new Error('No worker');
  return worker;
}

async function problemOf(promise: Promise<unknown>): Promise<DocumentProblem | 'none'> {
  try {
    await promise;
    return 'none';
  } catch (error) {
    if (error instanceof DocumentProblemError) return error.problem;
    throw error;
  }
}

beforeEach(() => {
  FakeWorker.created = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('location', new URL('http://localhost:3100/knowledge'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('readDocument', () => {
  it('refuses by name, size and declared type before reading anything', async () => {
    const big = { name: 'big.pdf', size: 21 * 1024 * 1024, type: 'application/pdf' } as File;
    expect(await problemOf(readDocument(big))).toBe('too_large');
    expect(await problemOf(readDocument(new File(['x'], 'setup.exe')))).toBe('unsupported_type');
    expect(await problemOf(readDocument(new File([], 'empty.txt')))).toBe('empty');
    const mislabelled = new File(['x'], 'notes.txt', { type: 'image/png' });
    expect(await problemOf(readDocument(mislabelled))).toBe('type_mismatch');
    expect(FakeWorker.created).toEqual([]);
  });

  it('refuses by the first bytes without starting a worker', async () => {
    const program = new File([Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])], 'a.pdf');
    expect(await problemOf(readDocument(program))).toBe('executable');
    const zip = new File([Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14])], 'loans.csv');
    expect(await problemOf(readDocument(zip))).toBe('archive');
    expect(FakeWorker.created).toEqual([]);
  });

  it('hands the file to a module worker, and ends the worker once it answers', async () => {
    const progress: string[] = [];
    const reading = readDocument(notes(), {
      onProgress: ({ done, total }) => progress.push(`${String(done)}/${String(total)}`),
    });
    const worker = await started();
    expect(String(worker.url)).toContain('parse.worker');
    expect(worker.options).toEqual({ type: 'module', name: 'document-reader' });
    const [sent] = worker.posted;
    expect(sent?.message).toMatchObject({
      type: 'text/plain',
      cMapUrl: 'http://localhost:3100/pdfjs/cmaps/',
    });
    expect(new TextDecoder().decode(sent?.message.bytes)).toBe('Meeting notes');
    // The bytes are moved to the worker, not copied.
    expect(sent?.transfer).toEqual([sent?.message.bytes]);

    worker.answer({ kind: 'progress', done: 1, total: 1 });
    worker.answer({ kind: 'done', document: DOCUMENT });
    await expect(reading).resolves.toEqual(DOCUMENT);
    expect(progress).toEqual(['1/1']);
    expect(worker.terminated).toBe(true);
  });

  it("rejects with the worker's reason for refusing the file", async () => {
    const reading = readDocument(notes());
    const worker = await started();
    worker.answer({ kind: 'problem', problem: 'not_text' });
    expect(await problemOf(reading)).toBe('not_text');
    expect(worker.terminated).toBe(true);
  });

  it('tells a failed reader apart from a bad file', async () => {
    const failed = readDocument(notes());
    (await started()).answer({ kind: 'failed' });
    await expect(failed).rejects.toBeInstanceOf(DocumentReaderError);

    FakeWorker.created = [];
    const crashed = readDocument(notes());
    const worker = await started();
    const preventDefault = vi.fn();
    worker.onerror?.({ preventDefault });
    await expect(crashed).rejects.toBeInstanceOf(DocumentReaderError);
    expect(preventDefault).toHaveBeenCalled();
    expect(worker.terminated).toBe(true);
  });

  it('gives up when the worker goes quiet for too long', async () => {
    vi.useFakeTimers();
    const reading = readDocument(notes());
    const worker = await started();
    const outcome = problemOf(reading);
    // Waiting for the worker moved the fake clock a little, so time from the last progress.
    vi.advanceTimersByTime(READ_TIMEOUTS.idleMs / 2);
    worker.answer({ kind: 'progress', done: 1, total: 3 });
    vi.advanceTimersByTime(READ_TIMEOUTS.idleMs - 1);
    expect(worker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await outcome).toBe('timed_out');
    expect(worker.terminated).toBe(true);
  });

  it('gives up after the total time, however steady the progress', async () => {
    vi.useFakeTimers();
    const reading = readDocument(notes());
    const worker = await started();
    const outcome = problemOf(reading);
    for (let elapsed = 0; elapsed < READ_TIMEOUTS.totalMs; elapsed += 30_000) {
      worker.answer({ kind: 'progress', done: 1, total: 1000 });
      vi.advanceTimersByTime(30_000);
    }
    expect(await outcome).toBe('timed_out');
  });

  it('stops when the person cancels', async () => {
    const controller = new AbortController();
    const reading = readDocument(notes(), { signal: controller.signal });
    const worker = await started();
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminated).toBe(true);

    await expect(readDocument(notes(), { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(FakeWorker.created).toHaveLength(1);
  });
});
