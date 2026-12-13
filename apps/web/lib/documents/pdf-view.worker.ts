// The document viewer's worker: pdf.js's own, which starts itself when loaded in a worker. It
// parses the PDF here and sends the page what to draw (lib/documents/pdf-view.ts).
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
