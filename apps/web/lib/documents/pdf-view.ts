import type * as PdfJsModule from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { CMAP_PATH } from './read';

type PdfJs = typeof PdfJsModule;

let loading: Promise<PdfJs> | null = null;

/**
 * pdf.js, loaded the first time a PDF is shown (it is large), with a worker of its own that
 * parses files apart from the page.
 */
function pdfjs(): Promise<PdfJs> {
  loading ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerPort = new Worker(
      new URL('./pdf-view.worker.ts', import.meta.url),
      { type: 'module', name: 'document-viewer' },
    );
    return lib;
  });
  return loading;
}

/**
 * Opens a PDF to draw its pages (SECURITY §4). Nothing in it runs: no scripts, forms or XFA;
 * links are not drawn. Fonts it embeds are drawn; the standard ones it only names fall back to
 * the system's, and JPEG 2000 pictures are left out, as their decoder isn't served.
 */
export async function openPdf(bytes: ArrayBuffer): Promise<PDFDocumentProxy> {
  const lib = await pdfjs();
  return lib.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: new URL(CMAP_PATH, location.href).href,
    cMapPacked: true,
    enableXfa: false,
    disableWorkerRendering: true,
    verbosity: lib.VerbosityLevel.ERRORS,
  }).promise;
}
