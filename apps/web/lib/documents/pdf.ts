// pdf.js's parser comes first: it sets `globalThis.pdfjsWorker`, so pdf.js parses in this same
// thread (the document worker) instead of starting a worker of its own.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import {
  DocumentProblemError,
  pdfBlocks,
  pdfLines,
  type DocumentBlock,
  type PdfLine,
} from '@nexus/core';
import { DOCUMENT_LIMITS } from '@nexus/shared';
import {
  getDocument,
  PasswordException,
  PermissionFlag,
  VerbosityLevel,
  version,
} from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * PDFs, read with pdf.js in the document worker (ARCHITECTURE §5.2, SECURITY §4). The legacy
 * build runs in every supported browser and in Node, where the tests run.
 *
 * pdf.js 6 has no code path that runs strings as code: CVE-2024-4367 (fixed in 4.2.67) came
 * from one, and the `isEvalSupported` switch that turned it off went with it.
 */

/** A character map's file name, as pdf.js asks for it. */
const CMAP_FILE = /^[\w-]+\.bcmap$/;

/**
 * pdf.js's loader for its character maps, which Chinese, Japanese and Korean text needs: from
 * where the app serves them, and nothing else. Standard fonts and image decoders don't matter to
 * text, so pdf.js does without them. Its own loader reads `document`, which workers don't have.
 */
class CharacterMaps {
  readonly #baseUrl: string | null;

  constructor({ cMapUrl }: { readonly cMapUrl: string | null }) {
    this.#baseUrl = cMapUrl;
  }

  async fetch(request: { readonly kind: string; readonly filename: string }): Promise<Uint8Array> {
    const { kind, filename } = request;
    if (kind !== 'cMapUrl' || this.#baseUrl === null || !CMAP_FILE.test(filename)) {
      throw new Error(`Not loaded: ${kind}`);
    }
    const response = await fetch(this.#baseUrl + filename);
    if (!response.ok) throw new Error(`Character map ${filename}: ${String(response.status)}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

export interface PdfOptions {
  /** Where the character maps are served, ending in a slash. */
  readonly cMapUrl?: string | undefined;
  /** Called after each page is read. */
  readonly onPage?: ((done: number, total: number) => void) | undefined;
}

export interface PdfContent {
  readonly blocks: DocumentBlock[];
  readonly pageCount: number;
  readonly parser: string;
}

/**
 * A PDF's text as blocks, page by page. Refused: over `maxPdfPages` pages, locked with a password,
 * or encrypted against copying text. A file pdf.js can't open is `unreadable`.
 */
export async function readPdf(data: Uint8Array, options: PdfOptions = {}): Promise<PdfContent> {
  const task = getDocument({
    data,
    cMapUrl: options.cMapUrl,
    cMapPacked: true,
    BinaryDataFactory: CharacterMaps,
    useWorkerFetch: false,
    // Text only: no fonts installed, nothing drawn, and no forms or images decoded.
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    disableWorkerRendering: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWasm: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const document = await task.promise;
    const total = document.numPages;
    if (total > DOCUMENT_LIMITS.maxPdfPages) throw new DocumentProblemError('too_many_pages');
    // An encrypted file opens here only if it needs no password; it may forbid printing, but
    // not copying, its text.
    const permissions = await document.getPermissions();
    if (permissions && !permissions.has(PermissionFlag.COPY)) {
      throw new DocumentProblemError('protected');
    }
    const pages: PdfLine[][] = [];
    for (let number = 1; number <= total; number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      pages.push(pdfLines(content.items.flatMap((item) => ('str' in item ? [item] : []))));
      page.cleanup();
      options.onPage?.(number, total);
    }
    return { blocks: pdfBlocks(pages), pageCount: total, parser: `pdf.js ${version}` };
  } catch (error) {
    if (error instanceof DocumentProblemError) throw error;
    throw new DocumentProblemError(error instanceof PasswordException ? 'protected' : 'unreadable');
  } finally {
    await task.destroy();
  }
}
