import {
  contentProblem,
  documentTypeOf,
  DocumentProblemError,
  fileProblem,
  SNIFF_BYTES,
} from '@nexus/core';
import type { ParsedDocument, ParseProgress, ParseRequest, ParseResponse } from './parse';

/**
 * Reading a file the person chose (ARCHITECTURE §5.2, SECURITY §4). Its name, size and declared
 * type, then its first bytes, are checked here, so a wrong file loads no parser at all. It is
 * then parsed in a worker that loads only the parser its type needs. The worker ends when it
 * answers, when the person cancels, or when it takes too long, so a hostile file (a zip whose
 * directory lies about its size, say) costs no more than that wait.
 */

/** How long reading may go without progress, and in all. */
export const READ_TIMEOUTS = { idleMs: 60_000, totalMs: 300_000 } as const;

/** Where pdf.js's character maps are served; `scripts/pdfjs-assets.ts` copies them there. */
export const CMAP_PATH = '/pdfjs/cmaps/';

export interface ReadOptions {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: ParseProgress) => void) | undefined;
}

/** The reader stopped for a reason of its own, not the file's: a parser that didn't load, say. */
export class DocumentReaderError extends Error {
  constructor() {
    super('The document reader stopped unexpectedly.');
    this.name = 'DocumentReaderError';
  }
}

function cancelled(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('Reading was cancelled.', 'AbortError');
}

function parseInWorker(
  request: ParseRequest,
  { signal, onProgress }: ReadOptions,
): Promise<ParsedDocument> {
  return new Promise<ParsedDocument>((resolve, reject) => {
    const worker = new Worker(new URL('./parse.worker.ts', import.meta.url), {
      type: 'module',
      name: 'document-reader',
    });
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(idle);
      clearTimeout(total);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const fail = (error: Error) => {
      finish();
      reject(error);
    };
    const onAbort = () => {
      fail(cancelled(signal));
    };
    const timedOut = () => {
      fail(new DocumentProblemError('timed_out'));
    };
    const restartIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(timedOut, READ_TIMEOUTS.idleMs);
    };

    worker.onmessage = ({ data }: MessageEvent<ParseResponse>) => {
      switch (data.kind) {
        case 'progress':
          restartIdle();
          onProgress?.({ done: data.done, total: data.total });
          break;
        case 'done':
          finish();
          resolve(data.document);
          break;
        case 'problem':
          fail(new DocumentProblemError(data.problem));
          break;
        case 'failed':
          fail(new DocumentReaderError());
          break;
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fail(new DocumentReaderError());
    };
    worker.onmessageerror = () => {
      fail(new DocumentReaderError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const total = setTimeout(timedOut, READ_TIMEOUTS.totalMs);
    restartIdle();
    worker.postMessage(request, [request.bytes]);
  });
}

/**
 * Reads a file into passages, ready to upload and index. Rejects with a `DocumentProblemError`
 * when the file can't be added (`DOCUMENT_PROBLEMS` says why, in words for the person), with a
 * `DocumentReaderError` when the reader itself failed, and with the signal's reason if cancelled.
 */
export async function readDocument(file: File, options: ReadOptions = {}): Promise<ParsedDocument> {
  options.signal?.throwIfAborted();
  const problem = fileProblem(file);
  if (problem !== undefined) throw new DocumentProblemError(problem);
  const type = documentTypeOf(file.name);
  if (type === undefined) throw new DocumentProblemError('unsupported_type');
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  const headProblem = contentProblem(type, head);
  if (headProblem !== undefined) throw new DocumentProblemError(headProblem);
  const bytes = await file.arrayBuffer();
  options.signal?.throwIfAborted();
  const cMapUrl = new URL(CMAP_PATH, location.href).href;
  return parseInWorker({ type, bytes, cMapUrl }, options);
}
