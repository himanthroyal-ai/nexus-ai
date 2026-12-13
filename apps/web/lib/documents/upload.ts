import { DocumentProblemError } from '@nexus/core';
import {
  DOCUMENT_LIMITS,
  DOCUMENT_PROBLEMS,
  type DocumentChunkInput,
  type DocumentCreate,
  type DocumentItem,
} from '@nexus/shared';
import { ApiError } from '@/lib/api';
import { completeDocument, deleteDocument, indexPassages, startDocument } from './api';
import type { ParsedDocument } from './parse';
import { DocumentReaderError, readDocument } from './read';

/**
 * Adding a document (ARCHITECTURE §5.2). The file is read here, in a worker. The server starts
 * the document within the limits; the file then goes straight to private storage while its
 * passages are indexed, one batch at a time; finally the server checks the file that arrived
 * and the document is ready. The same file again resumes where it stopped.
 */

/** Where adding a file has got to. */
export type AddProgress =
  /** Reading the file: pages of a PDF, one step for the other formats. */
  | { readonly stage: 'reading'; readonly done: number; readonly total: number }
  | { readonly stage: 'starting' }
  /** Indexing passages, and uploading the file at the same time. */
  | {
      readonly stage: 'indexing';
      readonly indexed: number;
      readonly total: number;
      /** Bytes of the file uploaded, of `size`; `size` is 0 when the file is there already. */
      readonly uploaded: number;
      readonly size: number;
    }
  | { readonly stage: 'finishing' };

export type AddOutcome =
  /** `existed`: the same file was added before, and nothing more was sent. */
  | { readonly kind: 'ready'; readonly document: DocumentItem; readonly existed: boolean }
  /**
   * The free indexing allowance ran out: what was indexed is kept, and adding the same file
   * again within a day goes on from there.
   */
  | { readonly kind: 'paused'; readonly document: DocumentItem; readonly reason: string };

/** The file didn't reach storage. */
export class UploadFailedError extends Error {
  readonly status: number;

  constructor(status: number) {
    super('The file couldn’t be uploaded. Check your connection and try again.');
    this.name = 'UploadFailedError';
    this.status = status;
  }
}

/** Sends the file to the upload link, reporting the bytes sent. */
export type FileUploader = (
  url: string,
  file: Blob,
  contentType: string,
  options: { readonly signal: AbortSignal; readonly onProgress: (sent: number) => void },
) => Promise<void>;

/** What adding a document uses, replaced in tests. */
export interface AddDependencies {
  readonly read: typeof readDocument;
  readonly start: typeof startDocument;
  readonly index: typeof indexPassages;
  readonly complete: typeof completeDocument;
  readonly remove: typeof deleteDocument;
  readonly upload: FileUploader;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface AddOptions {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: AddProgress) => void) | undefined;
  readonly dependencies?: Partial<AddDependencies> | undefined;
}

/** How long to wait before trying a batch again, while another batch holds the document. */
export const BUSY_WAIT_MS = 1_500;
const BUSY_TRIES = 10;
/** Waits before trying again when the server or the connection failed: 2, 4, then 8 s. */
const FAILURE_WAITS_MS = [2_000, 4_000, 8_000] as const;

const TITLE_MAX = 300;
const FILENAME_MAX = 255;

/** A document's first title: its file's name without the extension. */
export function titleFor(filename: string): string {
  const name = filename.trim();
  const dot = name.lastIndexOf('.');
  const stem = (dot > 0 ? name.slice(0, dot) : name).trim();
  return Array.from(stem === '' ? name : stem)
    .slice(0, TITLE_MAX)
    .join('')
    .trim();
}

/** A file name the server takes: at most 255 characters, keeping the extension. */
export function filenameFor(filename: string): string {
  if (filename.length <= FILENAME_MAX) return filename;
  const dot = filename.lastIndexOf('.');
  const extension = dot > 0 && filename.length - dot <= 10 ? filename.slice(dot) : '';
  let stem = '';
  for (const character of filename.slice(0, filename.length - extension.length)) {
    if (stem.length + character.length + extension.length > FILENAME_MAX) break;
    stem += character;
  }
  return stem + extension;
}

/** What the server is told about a file read in the browser. */
export function documentCreate(file: File, parsed: ParsedDocument): DocumentCreate {
  return {
    title: titleFor(file.name),
    filename: filenameFor(file.name),
    mimeType: parsed.type,
    sizeBytes: file.size,
    sha256: parsed.sha256,
    parser: parsed.parser,
    pageCount: parsed.pageCount,
    language: parsed.language,
    ftsConfig: parsed.ftsConfig,
    chunkCount: parsed.chunks.length,
    tokenCount: parsed.tokenCount,
  };
}

const encoder = new TextEncoder();
/** `{"chunks":[` and `]}`, around the passages. */
const BATCH_OVERHEAD = 13;

/**
 * The passages still to index, in order, in batches the API takes: at most `chunkBatchSize`
 * passages and `chunkBatchBytes` of JSON each.
 */
export function passageBatches(
  chunks: readonly DocumentChunkInput[],
  stored: ReadonlySet<number> = new Set(),
): DocumentChunkInput[][] {
  const batches: DocumentChunkInput[][] = [];
  let batch: DocumentChunkInput[] = [];
  let bytes = BATCH_OVERHEAD;
  for (const chunk of chunks) {
    if (stored.has(chunk.ordinal)) continue;
    const size = encoder.encode(JSON.stringify(chunk)).length + 1;
    const full =
      batch.length >= DOCUMENT_LIMITS.chunkBatchSize ||
      bytes + size > DOCUMENT_LIMITS.chunkBatchBytes;
    if (batch.length > 0 && full) {
      batches.push(batch);
      batch = [];
      bytes = BATCH_OVERHEAD;
    }
    batch.push(chunk);
    bytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Only the fields the API takes: the reader's passages may carry more. */
export function chunkInput(chunk: ParsedDocument['chunks'][number]): DocumentChunkInput {
  return {
    ordinal: chunk.ordinal,
    content: chunk.content,
    tokenCount: chunk.tokenCount,
    pageStart: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    headingPath: chunk.headingPath,
    charStart: chunk.charStart,
    charEnd: chunk.charEnd,
  };
}

function aborted(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new DOMException('Cancelled.', 'AbortError');
}

/** Resolves after `ms`, or rejects when the signal aborts first. */
export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(aborted(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(aborted(signal));
    }
    signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * Uploads with XMLHttpRequest, the one browser API that reports bytes sent. Storage refuses to
 * replace a file: one that is there already (an earlier try that got through) counts as sent,
 * and finishing checks it is the right one.
 */
export const uploadWithProgress: FileUploader = (url, file, contentType, options) =>
  new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal.aborted) {
      reject(aborted(signal));
      return;
    }
    const request = new XMLHttpRequest();
    const stop = () => {
      request.abort();
    };
    request.open('PUT', url);
    request.setRequestHeader('content-type', contentType);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onProgress(event.loaded);
    };
    request.onload = () => {
      signal.removeEventListener('abort', stop);
      const there =
        request.status === 409 ||
        (request.status === 400 && /already exists|duplicate/i.test(request.responseText));
      if ((request.status >= 200 && request.status < 300) || there) {
        options.onProgress(file.size);
        resolve();
      } else {
        reject(new UploadFailedError(request.status));
      }
    };
    request.onerror = () => {
      signal.removeEventListener('abort', stop);
      reject(new UploadFailedError(0));
    };
    request.onabort = () => {
      reject(aborted(signal));
    };
    signal.addEventListener('abort', stop, { once: true });
    request.send(file);
  });

const DEFAULTS: AddDependencies = {
  read: readDocument,
  start: startDocument,
  index: indexPassages,
  complete: completeDocument,
  remove: deleteDocument,
  upload: uploadWithProgress,
  wait: waitFor,
};

/** The failure is worth another try: the server, the connection or a batch in the way. */
function transient(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.retryable && error.body?.code !== 'quota_exhausted';
  }
  // fetch rejects with a TypeError when the connection fails. A batch that timed out is safe to
  // send again: the server skips the passages it already has.
  return (
    error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
  );
}

const isBusy = (error: unknown): boolean =>
  error instanceof ApiError && error.body?.code === 'conflict' && error.retryable;

const isQuota = (error: unknown): boolean =>
  error instanceof ApiError && error.body?.code === 'quota_exhausted';

/**
 * Adds a file to the person's documents. Rejects with a `DocumentProblemError` when the file
 * can't be added (`DOCUMENT_PROBLEMS` says why), a `DocumentReaderError` when the reader
 * failed, an `ApiError` when the server refused (a limit reached, say: its message says what to
 * do), an `UploadFailedError`, or the signal's reason when cancelled. A cancelled document is
 * deleted, so it doesn't count against the limits; one that failed is kept, unfinished, so that
 * adding the file again resumes (the hourly cleanup deletes it after a day).
 */
export async function addDocument(file: File, options: AddOptions = {}): Promise<AddOutcome> {
  const deps: AddDependencies = { ...DEFAULTS, ...options.dependencies };
  const signal = options.signal ?? new AbortController().signal;
  const report = (progress: AddProgress) => {
    if (!signal.aborted) options.onProgress?.(progress);
  };

  const parsed = await deps.read(file, {
    signal,
    onProgress: ({ done, total }) => {
      report({ stage: 'reading', done, total });
    },
  });
  if (parsed.chunks.length === 0) throw new DocumentProblemError('no_text');
  signal.throwIfAborted();

  report({ stage: 'starting' });
  const started = await deps.start(documentCreate(file, parsed), { signal });
  if (started.outcome === 'exists' && started.document.status === 'ready') {
    return { kind: 'ready', document: started.document, existed: true };
  }

  const { document } = started;
  try {
    return await finish(deps, file, parsed, started, signal, report);
  } catch (error) {
    if (error instanceof PausedError) return { kind: 'paused', document, reason: error.message };
    // Cancelled: take back what it reserved of the limits. A failure keeps what was indexed,
    // and adding the same file again goes on from there.
    if (signal.aborted) await deps.remove(document.id).catch(() => undefined);
    throw error;
  }
}

/** Indexing stopped until the free allowance comes back. */
class PausedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PausedError';
  }
}

async function finish(
  deps: AddDependencies,
  file: File,
  parsed: ParsedDocument,
  started: Awaited<ReturnType<typeof startDocument>>,
  signal: AbortSignal,
  report: (progress: AddProgress) => void,
): Promise<AddOutcome> {
  const { document } = started;
  const stored = new Set(started.stored);
  const total = parsed.chunks.length;
  const size = started.upload ? file.size : 0;
  let indexed = stored.size;
  let uploaded = 0;
  const progress = () => {
    report({ stage: 'indexing', indexed: Math.min(indexed, total), total, uploaded, size });
  };
  progress();

  // The file goes up while the passages are indexed. A failed upload stops the indexing.
  const uploading = new AbortController();
  const both = AbortSignal.any([signal, uploading.signal]);
  const upload = started.upload
    ? deps
        .upload(started.upload.url, file, started.upload.contentType, {
          signal: both,
          onProgress: (sent) => {
            uploaded = sent;
            progress();
          },
        })
        .catch((error: unknown) => {
          uploading.abort(error);
          throw error;
        })
    : Promise.resolve();
  // Rejections are handled once the batches are done; don't let one go unheard meanwhile.
  upload.catch(() => undefined);

  try {
    for (const batch of passageBatches(parsed.chunks.map(chunkInput), stored)) {
      indexed = await indexBatch(deps, document.id, batch, both);
      progress();
    }
  } catch (error) {
    if (uploading.signal.aborted) throw uploading.signal.reason;
    if (isQuota(error) && error instanceof ApiError) {
      // The file still goes up, so going on later has less to do.
      await upload.catch(() => undefined);
      throw new PausedError(error.message);
    }
    uploading.abort(new DOMException('Stopped.', 'AbortError'));
    throw error;
  }
  await upload;

  report({ stage: 'finishing' });
  const ready = await deps.complete(document.id, { signal });
  return { kind: 'ready', document: ready, existed: false };
}

/** Indexes one batch, waiting out a busy document and trying a failure again a few times. */
async function indexBatch(
  deps: AddDependencies,
  id: string,
  batch: readonly DocumentChunkInput[],
  signal: AbortSignal,
): Promise<number> {
  let busy = 0;
  let failures = 0;
  for (;;) {
    try {
      return await deps.index(id, batch, { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (isBusy(error) && busy < BUSY_TRIES) {
        busy += 1;
        await deps.wait(BUSY_WAIT_MS, signal);
        continue;
      }
      const wait = FAILURE_WAITS_MS[failures];
      if (transient(error) && !isBusy(error) && wait !== undefined) {
        failures += 1;
        await deps.wait(wait, signal);
        continue;
      }
      throw error;
    }
  }
}

/** What to tell the person when a file couldn't be added. */
export function addFailureMessage(error: unknown): string {
  if (error instanceof DocumentProblemError) return DOCUMENT_PROBLEMS[error.problem];
  if (error instanceof DocumentReaderError) {
    return 'The document reader stopped unexpectedly. Reload the page and try again.';
  }
  if (error instanceof UploadFailedError) return error.message;
  if (error instanceof ApiError) return error.message;
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return 'The server took too long to answer. Try again.';
  }
  return 'This file couldn’t be added. Check your connection and try again.';
}

/** How far along adding is, from 0 to 1: reading, then indexing and uploading, then finishing. */
export function addFraction(progress: AddProgress): number {
  switch (progress.stage) {
    case 'reading':
      return progress.total === 0 ? 0 : 0.25 * (progress.done / progress.total);
    case 'starting':
      return 0.25;
    case 'indexing': {
      const passages = progress.total === 0 ? 1 : progress.indexed / progress.total;
      const file = progress.size === 0 ? 1 : progress.uploaded / progress.size;
      return 0.25 + 0.7 * Math.min(passages, file);
    }
    case 'finishing':
      return 0.95;
  }
}

/** What adding is doing now, in a few words. */
export function addLabel(progress: AddProgress): string {
  switch (progress.stage) {
    case 'reading':
      return progress.total > 1
        ? `Reading page ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`
        : 'Reading the file';
    case 'starting':
      return 'Starting';
    case 'indexing':
      return (
        `Indexing ${progress.indexed.toLocaleString()} of ` +
        `${progress.total.toLocaleString()} passages`
      );
    case 'finishing':
      return 'Checking the file';
  }
}
