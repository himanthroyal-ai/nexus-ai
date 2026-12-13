import { describe, expect, it } from 'vitest';
import {
  contentProblem,
  documentTypeOf,
  fileProblem,
  pdfBlocks,
  pdfLines,
  zipProblem,
  type PdfLine,
  type PdfTextItem,
} from '../src';

const PDF = 'application/pdf';
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEXT = 'text/plain';
const CSV = 'text/csv';

const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));
const bytes = (...parts: (string | readonly number[])[]) =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? ascii(part) : [...part])));
const u16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
const u32 = (value: number) => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
];

/** A zip with these entries: only its directory is real, which is all `zipProblem` reads. */
function zip(
  entries: readonly { name: string; size?: number; flags?: number }[],
  comment = '',
): Uint8Array {
  const local: number[] = [];
  const directory: number[] = [];
  for (const { name, size = 10, flags = 0 } of entries) {
    const offset = local.length;
    local.push(...u32(0x04034b50), ...u16(20), ...u16(flags), ...u16(8), ...u32(0));
    local.push(...u32(0), ...u32(0), ...u32(size), ...u16(name.length), ...u16(0), ...ascii(name));
    directory.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(flags), ...u16(8));
    directory.push(...u32(0), ...u32(0), ...u32(0), ...u32(size), ...u16(name.length));
    directory.push(...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset));
    directory.push(...ascii(name));
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length)];
  end.push(...u16(entries.length), ...u32(directory.length), ...u32(local.length));
  end.push(...u16(comment.length), ...ascii(comment));
  return Uint8Array.from([...local, ...directory, ...end]);
}

const WORD_PARTS = [
  { name: '[Content_Types].xml' },
  { name: '_rels/.rels' },
  { name: 'word/document.xml' },
];

describe('fileProblem', () => {
  it('tells the type by the extension, in any case', () => {
    expect(documentTypeOf('Report.PDF')).toBe(PDF);
    expect(documentTypeOf('notes.markdown')).toBe('text/markdown');
    expect(documentTypeOf('archive.tar.gz')).toBeUndefined();
    expect(documentTypeOf('README')).toBeUndefined();
  });

  it.each([
    [{ name: 'a.pdf', size: 10, type: 'application/pdf' }, undefined],
    [{ name: 'a.csv', size: 10, type: 'application/vnd.ms-excel' }, undefined],
    [{ name: 'a.txt', size: 10, type: 'text/plain; charset=UTF-8' }, undefined],
    [{ name: 'a.docx', size: 10, type: '' }, undefined],
    [{ name: 'a.md', size: 10, type: 'application/octet-stream' }, undefined],
    [{ name: 'photo.png', size: 10, type: 'image/png' }, 'unsupported_type'],
    [{ name: 'a.pdf', size: 0, type: 'application/pdf' }, 'empty'],
    [{ name: 'a.pdf', size: 20 * 1024 * 1024 + 1, type: 'application/pdf' }, 'too_large'],
    [{ name: 'a.pdf', size: 10, type: 'application/x-msdownload' }, 'type_mismatch'],
    [{ name: 'a.csv', size: 10, type: 'application/zip' }, 'type_mismatch'],
  ] as const)('judges %o as %s', (file, problem) => {
    expect(fileProblem(file)).toBe(problem);
  });
});

describe('contentProblem', () => {
  const windowsProgram = bytes('MZ', [0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
  const linuxProgram = bytes([0x7f], 'ELF', [0x02, 0x01]);
  const zipFile = bytes('PK', [0x03, 0x04, 0x14, 0x00]);
  const oldOffice = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const gzip = bytes([0x1f, 0x8b, 0x08, 0x00]);
  const tar = bytes(new Array<number>(257).fill(0x61), 'ustar', [0x00]);

  it('wants a PDF header within the first 1024 bytes', () => {
    expect(contentProblem(PDF, bytes('%PDF-1.7\n'))).toBeUndefined();
    expect(contentProblem(PDF, bytes('junk before it\n%PDF-1.4\n'))).toBeUndefined();
    expect(contentProblem(PDF, bytes('x'.repeat(1100), '%PDF-1.4'))).toBe('type_mismatch');
    expect(contentProblem(PDF, bytes('Hello'))).toBe('type_mismatch');
    expect(contentProblem(PDF, zipFile)).toBe('archive');
  });

  it('refuses programs, whatever the name says', () => {
    for (const type of [PDF, WORD, TEXT] as const) {
      expect(contentProblem(type, windowsProgram)).toBe('executable');
      expect(contentProblem(type, linuxProgram)).toBe('executable');
    }
  });

  it('wants a zip for Word, and tells old or locked Word files apart', () => {
    expect(contentProblem(WORD, zipFile)).toBeUndefined();
    expect(contentProblem(WORD, oldOffice)).toBe('old_word');
    expect(contentProblem(WORD, gzip)).toBe('archive');
    expect(contentProblem(WORD, bytes('%PDF-1.7'))).toBe('type_mismatch');
  });

  it('wants text without zero bytes, unless it is UTF-16', () => {
    expect(contentProblem(CSV, bytes('name,value\nMZ,Mozambique\n'))).toBeUndefined();
    expect(contentProblem(TEXT, bytes('MZ is a country code.'))).toBeUndefined();
    expect(contentProblem(TEXT, bytes('text', [0x00], 'more'))).toBe('not_text');
    expect(contentProblem(TEXT, bytes([0xff, 0xfe], 'h', [0x00], 'i', [0x00]))).toBeUndefined();
    expect(contentProblem(TEXT, zipFile)).toBe('archive');
    expect(contentProblem(CSV, gzip)).toBe('archive');
    expect(contentProblem(TEXT, tar)).toBe('archive');
    expect(contentProblem(CSV, oldOffice)).toBe('type_mismatch');
    expect(contentProblem(TEXT, bytes('%PDF-1.7'))).toBe('type_mismatch');
  });
});

describe('zipProblem', () => {
  it('accepts a Word file', () => {
    expect(zipProblem(zip(WORD_PARTS))).toBeUndefined();
    expect(zipProblem(zip(WORD_PARTS, 'a comment after the directory'))).toBeUndefined();
  });

  it('refuses macros, other zips and encrypted parts', () => {
    expect(zipProblem(zip([...WORD_PARTS, { name: 'word/vbaProject.bin' }]))).toBe('macros');
    expect(zipProblem(zip([{ name: '[Content_Types].xml' }, { name: 'xl/workbook.xml' }]))).toBe(
      'type_mismatch',
    );
    expect(zipProblem(zip([...WORD_PARTS, { name: 'word/media/a.png', flags: 1 }]))).toBe(
      'protected',
    );
  });

  it('refuses a file that unzips to more than 100 MB, or has too many parts', () => {
    const bomb = [...WORD_PARTS, { name: 'word/media/zeros.bin', size: 101 * 1024 * 1024 }];
    expect(zipProblem(zip(bomb))).toBe('too_large_unzipped');
    const crowd = Array.from({ length: 5001 }, (_, index) => ({ name: `p${String(index)}` }));
    expect(zipProblem(zip([...WORD_PARTS, ...crowd]))).toBe('too_large_unzipped');
  });

  it('finds nothing to read in damaged files', () => {
    expect(zipProblem(bytes('PK', [0x03, 0x04], 'not really a zip'))).toBe('unreadable');
    const cut = zip(WORD_PARTS);
    expect(zipProblem(cut.subarray(40))).toBe('unreadable');
  });
});

/** A run of text at (x, y) in a font of `size` points. */
const run = (str: string, x: number, y: number, size = 11, hasEOL = false): PdfTextItem => ({
  str,
  transform: [size, 0, 0, size, x, y],
  width: str.length * size * 0.5,
  height: size,
  hasEOL,
});

describe('pdfLines', () => {
  it('joins runs on a baseline, with spaces where there are gaps', () => {
    const lines = pdfLines([
      run('Hello', 72, 700),
      run('world', 106, 700, 11, true),
      run('infor', 72, 686),
      run('mation', 99.5, 686),
      run('1', 133, 690, 7),
    ]);
    expect(lines.map((line) => line.text)).toEqual(['Hello world', 'information1']);
    expect(lines[1]).toMatchObject({ size: 11, y: 686, x: 72 });
  });

  it('starts a new line where the baseline moves, and skips empty ones', () => {
    const lines = pdfLines([
      run('First', 72, 700),
      run(' ', 100, 700, 11, true),
      run('Second', 72, 680),
    ]);
    expect(lines.map((line) => line.text)).toEqual(['First', 'Second']);
  });
});

/** A page's lines, from the top: [text, size], 14 points apart unless a gap is given. */
function page(...rows: readonly (readonly [string, number, number?])[]): PdfLine[] {
  let y = 800;
  return rows.map(([text, size, gap = 14]) => {
    y -= gap;
    return { text, size, y, x: 72 };
  });
}

describe('pdfBlocks', () => {
  it('drops running lines, finds headings by size, and keeps pages', () => {
    const pages = [
      page(
        ['Larkfield Makerspace Handbook', 9],
        ['Member Handbook', 20, 30],
        ['1 Membership', 15, 30],
        ['Members pay a monthly fee and get a key fob that opens the', 11, 20],
        ['workshop. Fees are reviewed every year by the com-', 11],
        ['mittee.', 11],
        ['Students pay half.', 11, 24],
        ['Page 1 of 3', 9, 400],
      ),
      page(
        ['Larkfield Makerspace Handbook', 9],
        ['2 Safety', 15, 30],
        ['- Wear goggles at the lathe.', 11, 20],
        ['- Tie back long hair.', 11],
        ['Page 2 of 3', 9, 500],
      ),
      page(
        ['Larkfield Makerspace Handbook', 9],
        ['2.1 Laser cutter', 13, 30],
        ['Book the laser cutter for at most three hours a day.', 11, 20],
        ['Page 3 of 3', 9, 500],
      ),
    ];
    expect(pdfBlocks(pages)).toEqual([
      { kind: 'heading', level: 1, text: 'Member Handbook', page: 1 },
      { kind: 'heading', level: 2, text: '1 Membership', page: 1 },
      {
        kind: 'paragraph',
        text:
          'Members pay a monthly fee and get a key fob that opens the workshop. Fees are ' +
          'reviewed every year by the committee.',
        page: 1,
      },
      { kind: 'paragraph', text: 'Students pay half.', page: 1 },
      { kind: 'heading', level: 2, text: '2 Safety', page: 2 },
      { kind: 'paragraph', text: '- Wear goggles at the lathe.', page: 2 },
      { kind: 'paragraph', text: '- Tie back long hair.', page: 2 },
      { kind: 'heading', level: 3, text: '2.1 Laser cutter', page: 3 },
      { kind: 'paragraph', text: 'Book the laser cutter for at most three hours a day.', page: 3 },
    ]);
  });

  it('keeps a heading over two lines whole, and splits text at a new column', () => {
    const lines: PdfLine[] = [
      { text: 'A very long title that runs', size: 18, y: 760, x: 72 },
      { text: 'onto a second line', size: 18, y: 739, x: 72 },
      { text: 'Left column text ends here.', size: 11, y: 700, x: 72 },
      { text: 'More of the left column.', size: 11, y: 686, x: 72 },
      { text: 'Right column starts at the top.', size: 11, y: 700, x: 320 },
    ];
    expect(pdfBlocks([lines])).toEqual([
      {
        kind: 'heading',
        level: 1,
        text: 'A very long title that runs onto a second line',
        page: 1,
      },
      {
        kind: 'paragraph',
        text: 'Left column text ends here. More of the left column.',
        page: 1,
      },
      { kind: 'paragraph', text: 'Right column starts at the top.', page: 1 },
    ]);
  });

  it('reads a large line that ends a sentence as text, not a heading', () => {
    const lines = page(
      ['Thank you for joining us.', 16],
      ['The body text is smaller than that.', 11],
    );
    expect(pdfBlocks([lines]).map((block) => block.kind)).toEqual(['paragraph', 'paragraph']);
  });
});
