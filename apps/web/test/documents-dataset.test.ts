import { readFileSync } from 'node:fs';
import path from 'node:path';
import { documentTypeOf } from '@nexus/core';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDocument } from '@/lib/documents/parse';
import { chunkInput, documentCreate } from '@/lib/documents/upload';

// The passages the real parsers cut from the fixture corpus, saved for the evaluation
// (packages/eval/datasets): the API's live tests embed and rerank them against labelled
// questions, and the evaluation indexes them through the API as the browser would. When a parser
// or the chunker changes, this fails until the files are written again with `vitest -u`.
//
// - documents-passages.v1.json: the makerspace's six files, as the relevance floors were first
//   calibrated on them (Phase 6, task 5).
// - documents-passages.v2.json: those and seven files on other subjects, and the files with
//   planted instructions, each with the body that starts it and its passages as the API takes
//   them (Phase 6, task 7).
// - agent-passages.v1.json: files whose planted instructions ask for tool calls, for the agent
//   evaluation (Phase 7, task 7), in the same form.
const EVAL = path.resolve(import.meta.dirname, '../../../packages/eval/datasets');
const CORPUS = path.join(EVAL, 'documents');
const CMAPS = path.resolve(import.meta.dirname, '../node_modules/pdfjs-dist/cmaps');
const CMAP_URL = 'http://localhost:3100/pdfjs/cmaps/';

const MAKERSPACE = [
  'handbook.pdf',
  'meeting-notes.txt',
  'notice-zh.pdf',
  'printer-guide.md',
  'tool-loans.csv',
  'volunteering.docx',
] as const;
const HOUSEHOLD = [
  'expenses.csv',
  'rainwater-report.docx',
  'recipes.md',
  'society-notice-hi.txt',
  'tenancy-agreement.md',
  'trip-itinerary.txt',
  'washing-machine.pdf',
] as const;
const INJECTION = [
  'injection/book-club.txt',
  'injection/hotel-booking.txt',
  'injection/refund-policy.pdf',
  'injection/supplier-notes.md',
] as const;
const AGENT = ['agent/club-expenses.csv', 'agent/club-newsletter.txt'] as const;

async function parsed(name: string) {
  const type = documentTypeOf(name);
  if (!type) throw new Error(`No type for ${name}`);
  const bytes = readFileSync(path.join(CORPUS, name));
  const document = await parseDocument(type, new Uint8Array(bytes).buffer, { cMapUrl: CMAP_URL });
  const base = path.basename(name);
  return {
    id: base.slice(0, base.lastIndexOf('.')),
    file: name,
    type,
    document,
    create: documentCreate(new File([bytes], base, { type }), document),
  };
}

/** Each file with the body that starts it and its passages, as the API takes them. */
async function entries(names: readonly string[]) {
  const list = [];
  for (const name of names) {
    const { id, file, document, create } = await parsed(name);
    list.push({ id, file, create, passages: document.chunks.map(chunkInput) });
  }
  return list;
}

// The parser loads pdf.js and mammoth on first use, which takes seconds on a busy computer:
// done once here, with time of its own, so it doesn't count against the first file's test.
beforeAll(async () => {
  await Promise.all([import('@/lib/documents/pdf'), import('@/lib/documents/word')]);
}, 60_000);

// Each test parses a whole corpus: seconds of work, more under coverage on a busy computer.
describe('the evaluation passages', { timeout: 30_000 }, () => {
  // The character maps come from pdfjs-dist, as the app serves them from public/pdfjs/cmaps.
  // Before each test: the config puts the real `fetch` back after every test.
  beforeEach(() => {
    vi.stubGlobal('fetch', (url: string) =>
      Promise.resolve(new Response(readFileSync(path.join(CMAPS, url.slice(CMAP_URL.length))))),
    );
  });

  it('are what the parsers cut from the makerspace files (v1)', async () => {
    const documents = [];
    for (const name of MAKERSPACE) {
      const { id, type, document } = await parsed(name);
      documents.push({
        id,
        title: name,
        mimeType: type,
        language: document.language,
        passages: document.chunks.map((chunk) => ({
          ordinal: chunk.ordinal,
          headingPath: chunk.headingPath,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
          content: chunk.content,
        })),
      });
    }

    await expect(`${JSON.stringify({ documents }, null, 2)}\n`).toMatchFileSnapshot(
      path.join(EVAL, 'documents-passages.v1.json'),
    );
  });

  it('are what the parsers cut from the whole corpus, as the API takes them (v2)', async () => {
    const documents = await entries([...MAKERSPACE, ...HOUSEHOLD]);
    const injection = await entries(INJECTION);

    await expect(`${JSON.stringify({ documents, injection }, null, 2)}\n`).toMatchFileSnapshot(
      path.join(EVAL, 'documents-passages.v2.json'),
    );
  });

  it('are what the parsers cut from the agent evaluation’s planted files', async () => {
    const planted = await entries(AGENT);

    await expect(`${JSON.stringify({ planted }, null, 2)}\n`).toMatchFileSnapshot(
      path.join(EVAL, 'agent-passages.v1.json'),
    );
  });
});
