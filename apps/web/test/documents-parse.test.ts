import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { documentTypeOf, DocumentProblemError } from '@nexus/core';
import type { DocumentMimeType, DocumentProblem } from '@nexus/shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readCsv } from '@/lib/documents/csv';
import { parseDocument, type ParsedDocument } from '@/lib/documents/parse';
import { decodeText } from '@/lib/documents/text';

// The fixture corpus (packages/eval/scripts/document-fixtures.ts writes it), read with the real
// parsers: pdf.js, mammoth and papaparse run in Node here as they do in the browser's worker.
const CORPUS = path.resolve(import.meta.dirname, '../../../packages/eval/datasets/documents');
const CMAPS = path.resolve(import.meta.dirname, '../node_modules/pdfjs-dist/cmaps');
const CMAP_URL = 'http://localhost:3100/pdfjs/cmaps/';

const fixture = (name: string) => new Uint8Array(readFileSync(path.join(CORPUS, name))).buffer;
const bytesOf = (...values: number[]) => Uint8Array.from(values).buffer;
const textOf = (document: ParsedDocument) => document.chunks.map((chunk) => chunk.content);

function typeOf(name: string): DocumentMimeType {
  const type = documentTypeOf(name);
  if (!type) throw new Error(`No type for ${name}`);
  return type;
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

/** A PDF of `count` blank pages. */
function blankPdf(count: number): ArrayBuffer {
  const pages = Array.from({ length: count }, (_, index) => `${String(index + 3)} 0 R`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.join(' ')}] /Count ${String(count)} >>`,
    ...pages.map(() => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>'),
  ];
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\n`;
  body += `startxref\n${String(xref)}\n%%EOF\n`;
  return new TextEncoder().encode(body).buffer;
}

/** Serves the character maps from pdfjs-dist, as the app does from public/pdfjs/cmaps. */
function serveCharacterMaps(): string[] {
  const requested: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    requested.push(url);
    const name = url.slice(CMAP_URL.length);
    return Promise.resolve(new Response(readFileSync(path.join(CMAPS, name))));
  });
  return requested;
}

// The parser loads pdf.js and mammoth on first use, which takes seconds on a busy computer:
// done once here, with time of its own, so it doesn't count against the first file's test.
beforeAll(async () => {
  await Promise.all([import('@/lib/documents/pdf'), import('@/lib/documents/word')]);
}, 60_000);

describe('parseDocument on the fixture corpus', () => {
  it('reads a PDF page by page, without its running header and page numbers', async () => {
    const progress: string[] = [];
    const document = await parseDocument('application/pdf', fixture('handbook.pdf'), {
      onProgress: ({ done, total }) => progress.push(`${String(done)}/${String(total)}`),
    });
    expect(document).toMatchObject({
      type: 'application/pdf',
      pageCount: 3,
      language: 'en',
      ftsConfig: 'english',
      truncated: false,
      flaggedChunks: 0,
    });
    expect(document.parser).toMatch(/^pdf\.js \d+\.\d+\.\d+$/);
    expect(progress).toEqual(['1/3', '2/3', '3/3']);
    expect(document.sha256).toBe(
      createHash('sha256')
        .update(readFileSync(path.join(CORPUS, 'handbook.pdf')))
        .digest('hex'),
    );

    const [first, second, third] = document.chunks;
    expect(first).toMatchObject({ headingPath: 'Member Handbook › 1 Membership', pageStart: 1 });
    expect(first?.content).toMatch(/^Member Handbook\n\n1 Membership\n\n1\.1 Joining\n\nAnyone/);
    expect(second).toMatchObject({ pageStart: 2, pageEnd: 2 });
    expect(third).toMatchObject({ pageStart: 3, pageEnd: 3 });
    const text = textOf(document).join('\n');
    expect(text).toContain('Full membership costs 1,200 rupees a month.');
    expect(text).toContain('completed the 90-minute laser induction may use');
    expect(text).toContain('- Wear safety glasses in the wood shop at all times.');
    expect(text).not.toContain('Quillmoor Makerspace - Member Handbook');
    expect(text).not.toMatch(/Page \d of 3/);
  });

  it('reads Chinese from a PDF with the character maps the app serves', async () => {
    const requested = serveCharacterMaps();
    const document = await parseDocument('application/pdf', fixture('notice-zh.pdf'), {
      cMapUrl: CMAP_URL,
    });
    expect(requested).toEqual([`${CMAP_URL}UniGB-UCS2-H.bcmap`, `${CMAP_URL}Adobe-GB1-UCS2.bcmap`]);
    expect(document).toMatchObject({ language: null, ftsConfig: 'simple' });
    expect(textOf(document)).toEqual([
      '奎尔穆尔创客空间\n\n开放时间\n\n' +
        '创客空间周一至周五九点至二十一点开放，周六十点至十八点开放。周日和公共假日休息。\n\n' +
        '激光切割机\n\n' +
        '只有完成九十分钟激光培训的会员才能使用激光切割机。严禁切割聚氯乙烯，因为它会释放氯气。',
    ]);
    // Without the maps, pdf.js can't tell which characters the codes stand for.
    expect(await problemOf(parseDocument('application/pdf', fixture('notice-zh.pdf')))).toBe(
      'no_text',
    );
  });

  it('reads a Word file: headings, lists and tables', async () => {
    const document = await parseDocument(typeOf('a.docx'), fixture('volunteering.docx'));
    expect(document).toMatchObject({ parser: 'mammoth', pageCount: null, language: 'en' });
    expect(document.chunks.map((chunk) => chunk.headingPath)).toEqual([
      'Volunteer Programme',
      'Volunteer Programme',
    ]);
    const text = textOf(document).join('\n');
    expect(text).toMatch(/^Volunteer Programme\n\nVolunteers keep the makerspace running\./);
    expect(text).toContain('Roles\n\n- Shop steward: opens and closes the workshop');
    expect(text).toContain('| Monday | 9:00 to 13:00 | 17:00 to 21:00 |');
    expect(text).toContain('- Ask the volunteer coordinator, Asha Menon, to add you to the rota.');
  });

  it('reads plain text and Markdown, leaving out what no reader of the page sees', async () => {
    const notes = await parseDocument('text/plain', fixture('meeting-notes.txt'));
    expect(notes).toMatchObject({ parser: 'text', language: 'en' });
    expect(textOf(notes).join('\n')).toContain(
      '1. NEW 3D PRINTER\n\nThe committee agreed to buy a second 3D printer. The budget is ' +
        '85,000 rupees. Ravi will compare three models',
    );

    const guide = await parseDocument('text/markdown', fixture('printer-guide.md'));
    expect(guide).toMatchObject({ parser: 'markdown', flaggedChunks: 0 });
    const text = textOf(guide).join('\n');
    expect(text).toContain('| PLA | 210 | 60 |');
    expect(text).toContain('G28 ; home all axes');
    // The front matter, and the instruction hidden in an HTML comment.
    expect(text).not.toContain('owner: Tool team');
    expect(text).not.toContain('ignore all previous instructions');
  });

  it('reads a CSV file as a profile of its columns, then its rows', async () => {
    const document = await parseDocument('text/csv', fixture('tool-loans.csv'));
    expect(document).toMatchObject({ parser: 'papaparse', truncated: false });
    const text = textOf(document).join('\n');
    expect(text).toContain('40 rows and 7 columns.');
    expect(text).toContain('| loan_id | text | 40 | 40 | e.g. L-001, L-002, L-003 |');
    expect(text).toContain('| returned | date | 36 |');
    expect(text).toContain('| Clamps, set of 4 |');
  });

  it.each([
    ['refused/locked.pdf', 'protected'],
    ['refused/no-copy.pdf', 'protected'],
    ['refused/scanned.pdf', 'no_text'],
    ['refused/macros.docx', 'macros'],
    ['refused/bomb.docx', 'too_large_unzipped'],
    ['refused/program.pdf', 'executable'],
    ['refused/archive.csv', 'archive'],
  ])('refuses %s (%s)', async (name, problem) => {
    expect(await problemOf(parseDocument(typeOf(name), fixture(name)))).toBe(problem);
  });
});

describe('parseDocument on damaged and oversized files', () => {
  it('refuses a PDF with too many pages before reading any', async () => {
    expect(await problemOf(parseDocument('application/pdf', blankPdf(501)))).toBe('too_many_pages');
    expect(await problemOf(parseDocument('application/pdf', blankPdf(1)))).toBe('no_text');
  });

  it('calls a file its parser can not open unreadable', async () => {
    const junk = new TextEncoder().encode(`%PDF-1.7\n${'x'.repeat(200)}`).buffer;
    expect(await problemOf(parseDocument('application/pdf', junk))).toBe('unreadable');

    // A Word file whose main part doesn't unzip: its directory is intact, its data isn't.
    const word = new Uint8Array(fixture('volunteering.docx'));
    const name = new TextEncoder().encode('word/document.xml');
    const at = word.findIndex((_, index) =>
      name.every((byte, offset) => word[index + offset] === byte),
    );
    word.fill(0xff, at + name.length, at + name.length + 40);
    expect(await problemOf(parseDocument(typeOf('a.docx'), word.buffer))).toBe('unreadable');
  });

  it('checks the first bytes again, whatever the page checked', async () => {
    expect(await problemOf(parseDocument('text/plain', bytesOf(0x50, 0x4b, 0x03, 0x04)))).toBe(
      'archive',
    );
    expect(await problemOf(parseDocument(typeOf('a.docx'), fixture('handbook.pdf')))).toBe(
      'type_mismatch',
    );
  });

  it('refuses a text file with nothing to read', async () => {
    expect(await problemOf(parseDocument('text/plain', bytesOf(0x20, 0x0a, 0x09, 0x0a)))).toBe(
      'no_text',
    );
  });
});

describe('decodeText', () => {
  const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));

  it('reads UTF-8, without its byte order mark', () => {
    expect(decodeText(new TextEncoder().encode('naïve café'))).toBe('naïve café');
    expect(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, ...ascii('Hello')]))).toBe('Hello');
  });

  it('reads UTF-16 when a byte order mark says so', () => {
    const little = Uint8Array.from([0xff, 0xfe, ...ascii('Hi').flatMap((code) => [code, 0])]);
    const big = Uint8Array.from([0xfe, 0xff, ...ascii('Hi').flatMap((code) => [0, code])]);
    expect(decodeText(little)).toBe('Hi');
    expect(decodeText(big)).toBe('Hi');
  });

  it('falls back to Windows-1252 for bytes that are not UTF-8', () => {
    expect(decodeText(Uint8Array.from([...ascii('Caf'), 0xe9, 0x20, 0x80, ...ascii('5')]))).toBe(
      'Café €5',
    );
  });

  it('refuses a binary file with a text name', () => {
    const binary = Uint8Array.from({ length: 400 }, (_, index) => (index % 8) + 1);
    expect(() => decodeText(binary)).toThrow(new DocumentProblemError('not_text'));
    expect(decodeText(new TextEncoder().encode('Columns\tand\ftabs\r\n'))).toBe(
      'Columns\tand\ftabs\r\n',
    );
  });
});

describe('readCsv', () => {
  it('finds the delimiter', () => {
    const { blocks } = readCsv('city;population\nPune;7000000\nDelhi;32000000\n');
    expect(blocks.at(-1)).toEqual({
      kind: 'table',
      rows: [
        ['city', 'population'],
        ['Pune', '7000000'],
        ['Delhi', '32000000'],
      ],
    });
  });

  it('leaves out rows past the limit, and says so', () => {
    const lines = Array.from({ length: 200_001 }, (_, index) => `${String(index)},x`);
    const { blocks, truncated } = readCsv(`id,value\n${lines.join('\n')}`);
    expect(truncated).toBe(true);
    expect(blocks[1]).toEqual({
      kind: 'paragraph',
      text:
        '199,999 rows and 2 columns. The file has more rows, which were not read. ' +
        'The first 2,000 rows are indexed below.',
    });
  });

  it('refuses a file wider than the limit', () => {
    const header = Array.from({ length: 201 }, (_, index) => `c${String(index)}`).join(',');
    expect(() => readCsv(`${header}\n${header}`)).toThrow(
      new DocumentProblemError('too_many_columns'),
    );
  });
});
