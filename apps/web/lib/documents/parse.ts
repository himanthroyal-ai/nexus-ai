import {
  contentProblem,
  DocumentProblemError,
  markdownBlocks,
  plainTextBlocks,
  prepareDocument,
  SNIFF_BYTES,
  type DocumentBlock,
  type PreparedDocument,
} from '@nexus/core';
import type { DocumentMimeType, DocumentProblem } from '@nexus/shared';
import { decodeText } from './text';

/**
 * Reading a document (ARCHITECTURE §5.2). This runs in the document worker, which loads only the
 * parser a file's type needs: pdf.js, mammoth or papaparse. Every format becomes blocks, which
 * `prepareDocument` cleans and cuts into passages. A file that can't be added rejects with a
 * `DocumentProblemError`; any other error means the reader itself failed (a parser that didn't
 * load, say).
 */

/** A document read and cut into passages, ready to be uploaded and indexed. */
export interface ParsedDocument extends PreparedDocument {
  readonly type: DocumentMimeType;
  /** The file's SHA-256 in hex, which finds a file added twice. */
  readonly sha256: string;
  /** What read it, such as `pdf.js 6.5.438`. */
  readonly parser: string;
  readonly pageCount: number | null;
  /** The CSV file has rows past `maxCsvRows`, which were not read. */
  readonly truncated: boolean;
}

/** Pages read of a PDF; one step for the other formats. */
export interface ParseProgress {
  readonly done: number;
  readonly total: number;
}

export interface ParseOptions {
  /** Where pdf.js's character maps are served, ending in a slash. */
  readonly cMapUrl?: string | undefined;
  readonly onProgress?: ((progress: ParseProgress) => void) | undefined;
}

/** What the page sends the document worker. */
export interface ParseRequest {
  readonly type: DocumentMimeType;
  readonly bytes: ArrayBuffer;
  readonly cMapUrl: string;
}

/** What the document worker sends back. */
export type ParseResponse =
  | ({ readonly kind: 'progress' } & ParseProgress)
  | { readonly kind: 'done'; readonly document: ParsedDocument }
  | { readonly kind: 'problem'; readonly problem: DocumentProblem }
  | { readonly kind: 'failed' };

const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface Content {
  readonly blocks: readonly DocumentBlock[];
  readonly parser: string;
  readonly pageCount?: number;
  readonly truncated?: boolean;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readContent(
  type: DocumentMimeType,
  buffer: ArrayBuffer,
  options: ParseOptions,
): Promise<Content> {
  const bytes = new Uint8Array(buffer);
  switch (type) {
    case 'application/pdf': {
      const { readPdf } = await import('./pdf');
      return readPdf(bytes, {
        cMapUrl: options.cMapUrl,
        onPage: (done, total) => {
          options.onProgress?.({ done, total });
        },
      });
    }
    case WORD: {
      const { readWord } = await import('./word');
      return { blocks: await readWord(buffer), parser: 'mammoth' };
    }
    case 'text/csv': {
      const text = decodeText(bytes);
      const { readCsv } = await import('./csv');
      return { ...readCsv(text), parser: 'papaparse' };
    }
    case 'text/markdown':
      return { blocks: markdownBlocks(decodeText(bytes)), parser: 'markdown' };
    case 'text/plain':
      return { blocks: plainTextBlocks(decodeText(bytes)), parser: 'text' };
  }
}

/**
 * Reads a file of a type NEXUS reads (`fileProblem` checked its name, size and declared type):
 * its first bytes are checked again, then it is hashed, parsed and cut into passages. A file
 * without text is refused (`no_text`): a scanned PDF, say.
 */
export async function parseDocument(
  type: DocumentMimeType,
  buffer: ArrayBuffer,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  const bytes = new Uint8Array(buffer);
  const problem = contentProblem(type, bytes.subarray(0, SNIFF_BYTES));
  if (problem) throw new DocumentProblemError(problem);
  // Hashed first: pdf.js takes the bytes over, which empties them here.
  const hash = await sha256(bytes);
  const content = await readContent(type, buffer, options);
  if (type !== 'application/pdf') options.onProgress?.({ done: 1, total: 1 });
  const prepared = prepareDocument(content.blocks);
  if (prepared.chunks.length === 0) throw new DocumentProblemError('no_text');
  return {
    ...prepared,
    type,
    sha256: hash,
    parser: content.parser,
    pageCount: content.pageCount ?? null,
    truncated: content.truncated ?? false,
  };
}
