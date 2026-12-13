// pdf.js's parser module ships without types. Importing it is all NEXUS does with it: that sets
// `globalThis.pdfjsWorker`, which pdf.js then uses in place of a worker of its own.
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs';
