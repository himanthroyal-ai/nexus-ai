/**
 * Documents as blocks (ARCHITECTURE §5.2). Every parser turns its format into the same few kinds
 * of block, so one chunker serves all of them and each passage knows its pages and headings.
 */
export type DocumentBlock =
  | {
      readonly kind: 'heading';
      readonly level: number;
      readonly text: string;
      readonly page?: number | undefined;
    }
  | { readonly kind: 'paragraph'; readonly text: string; readonly page?: number | undefined }
  | {
      readonly kind: 'table';
      /** The first row is the header. */
      readonly rows: readonly (readonly string[])[];
      readonly page?: number | undefined;
    }
  | { readonly kind: 'code'; readonly text: string; readonly page?: number | undefined };

const SPACES = /[\p{Zs}\t\f\v]+/gu;

/** The line with runs of spaces as one space, trimmed. */
export function tidyLine(line: string): string {
  return line.replace(SPACES, ' ').trim();
}

/** Text without the blank lines before it or the spaces after it: code keeps its first indent. */
export function trimLines(text: string): string {
  return text.replace(/^(?:[\p{Zs}\t]*\n)+/u, '').trimEnd();
}

/** Writing without spaces between words: Chinese and Japanese, and their punctuation. */
const UNSPACED = String.raw`[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\u3000-\u303F\uFF00-\uFFEF]`;
const ENDS_UNSPACED = new RegExp(`${UNSPACED}$`, 'u');
const STARTS_UNSPACED = new RegExp(`^${UNSPACED}`, 'u');

/**
 * The lines of one paragraph as running text. A word broken across lines with a hyphen is
 * joined again ("infor-" and "mation"); lines of Chinese or Japanese join without a space; other
 * line breaks become spaces.
 */
export function joinLines(lines: readonly string[]): string {
  let text = '';
  for (const raw of lines) {
    const line = tidyLine(raw);
    if (line === '') continue;
    if (text === '') text = line;
    else if (/\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(line)) text = text.slice(0, -1) + line;
    else if (ENDS_UNSPACED.test(text) && STARTS_UNSPACED.test(line)) text += line;
    else text += ` ${line}`;
  }
  return text;
}

/** A list item's marker: a bullet, a number or a letter. */
const LIST_ITEM = /^\s*(?:[-*+•▪◦‣]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+\S/u;

/** Whether a line starts a list item: "- milk", "2. Mix", "(b) Bake". */
export function isListItem(line: string): boolean {
  return LIST_ITEM.test(line);
}

/**
 * A numbered section heading: "2.1 Data", "Chapter 3", "Part II". A single number ("1. Milk")
 * reads as a list item just as often, so it stays a paragraph.
 */
const NUMBERED_HEADING =
  /^(?:(\d{1,2}(?:\.\d{1,2}){1,4})\.?|chapter \d{1,3}|part [ivx\d]{1,6})\s+\p{L}/iu;

/**
 * A plain-text line that stands alone as a heading: short, without closing punctuation, and
 * numbered or in capitals. Anything else stays a paragraph.
 */
function plainHeading(line: string): { level: number; text: string } | undefined {
  const text = tidyLine(line);
  if (text.length < 2 || text.length > 80 || /[.!?:;,]$/.test(text)) return undefined;
  const numbered = NUMBERED_HEADING.exec(text);
  if (numbered) {
    const level = numbered[1] === undefined ? 1 : numbered[1].split('.').length;
    return { level: Math.min(level, 6), text };
  }
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (
    letters.length >= 3 &&
    letters === letters.toUpperCase() &&
    letters !== letters.toLowerCase()
  ) {
    return { level: 1, text };
  }
  return undefined;
}

/** List items with their continuation lines, each as its own paragraph ("- item"). */
function listItems(lines: readonly string[]): DocumentBlock[] {
  const items: string[][] = [];
  for (const line of lines) {
    if (LIST_ITEM.test(line) || items.length === 0) items.push([line]);
    else items.at(-1)?.push(line);
  }
  return items.map((item) => ({
    kind: 'paragraph',
    text: joinLines(item).replace(/^(?:[*+•▪◦‣])\s+/u, '- '),
  }));
}

/** Blocks of a plain-text file: paragraphs between blank lines, lists, and evident headings. */
export function plainTextBlocks(text: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split(/\n[\p{Zs}\t]*\n/u)) {
    const lines = paragraph.split('\n').filter((line) => line.trim() !== '');
    const [first] = lines;
    if (first === undefined) continue;
    const heading = lines.length === 1 ? plainHeading(first) : undefined;
    if (heading) blocks.push({ kind: 'heading', ...heading });
    else if (LIST_ITEM.test(first)) blocks.push(...listItems(lines));
    else blocks.push({ kind: 'paragraph', text: joinLines(lines) });
  }
  return blocks;
}

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** The cells of a Markdown table row. */
function tableCells(line: string): string[] {
  const inner = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '');
  return inner.split(/(?<!\\)\|/).map((cell) => tidyLine(cell.replace(/\\\|/g, '|')));
}

/**
 * Blocks of a Markdown file: headings (`#` and underlined), paragraphs, list items, tables and
 * code. Front matter and HTML comments are left out: no reader of the rendered page sees them,
 * so they are a place to hide instructions rather than content.
 */
export function markdownBlocks(text: string): DocumentBlock[] {
  const source = text
    .replace(/\r\n?/g, '\n')
    .replace(/^---\n[\s\S]*?\n---[\p{Zs}\t]*(?:\n|$)/u, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const lines = source.split('\n');
  const blocks: DocumentBlock[] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length === 0) return;
    if (LIST_ITEM.test(paragraph[0] ?? '')) blocks.push(...listItems(paragraph));
    else blocks.push({ kind: 'paragraph', text: joinLines(paragraph) });
    paragraph = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fence = FENCE.exec(line);
    if (fence?.[1]) {
      endParagraph();
      const marker = fence[1];
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? '').trimStart().startsWith(marker)) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      const body = trimLines(code.join('\n'));
      if (body !== '') blocks.push({ kind: 'code', text: body });
      continue;
    }
    const atx = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (atx?.[1] && atx[2] !== undefined) {
      endParagraph();
      const title = tidyLine(atx[2]);
      if (title !== '') blocks.push({ kind: 'heading', level: atx[1].length, text: title });
      continue;
    }
    const next = lines[index + 1] ?? '';
    if (line.includes('|') && TABLE_SEPARATOR.test(next)) {
      endParagraph();
      const rows = [tableCells(line)];
      index += 2;
      while (index < lines.length && (lines[index] ?? '').includes('|')) {
        rows.push(tableCells(lines[index] ?? ''));
        index += 1;
      }
      index -= 1;
      blocks.push({ kind: 'table', rows });
      continue;
    }
    if (paragraph.length === 1 && /^\s{0,3}(=+|-+)\s*$/.test(line) && line.trim() !== '') {
      const title = tidyLine(paragraph[0] ?? '');
      paragraph = [];
      blocks.push({ kind: 'heading', level: line.trim().startsWith('=') ? 1 : 2, text: title });
      continue;
    }
    if (line.trim() === '' || /^\s{0,3}(?:\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
      endParagraph();
      continue;
    }
    // A new list item ends the one before; quote markers are left out.
    if (LIST_ITEM.test(line) && paragraph.length > 0 && !LIST_ITEM.test(paragraph[0] ?? '')) {
      endParagraph();
    }
    paragraph.push(line.replace(/^\s{0,3}>\s?/, ''));
  }
  endParagraph();
  return blocks;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Text with HTML character references decoded. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * Blocks of the HTML that mammoth makes from a Word file: headings, paragraphs, list items,
 * tables and preformatted text. Inline markup is dropped; images, scripts and styles too.
 */
export function htmlBlocks(html: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = [];
  const source = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const tags = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|([^<]+)/g;
  let text = '';
  let listDepth = 0;
  let inPre = false;
  let table: string[][] | undefined;
  let row: string[] | undefined;
  let cell: string | undefined;
  let headingLevel: number | undefined;

  const endText = () => {
    const value = inPre ? trimLines(text) : tidyLine(text.replace(/\n/g, ' '));
    text = '';
    return value;
  };
  const endBlock = (item: boolean) => {
    const value = endText();
    if (value === '') return;
    if (headingLevel !== undefined)
      blocks.push({ kind: 'heading', level: headingLevel, text: value });
    else if (item)
      blocks.push({
        kind: 'paragraph',
        text: `${'  '.repeat(Math.max(0, listDepth - 1))}- ${value}`,
      });
    else blocks.push({ kind: 'paragraph', text: value });
  };

  for (const match of source.matchAll(tags)) {
    const [, closing, rawName, , content] = match;
    if (content !== undefined) {
      const decoded = decodeEntities(content);
      if (cell !== undefined) cell += decoded;
      else text += decoded;
      continue;
    }
    const name = (rawName ?? '').toLowerCase();
    const opening = closing !== '/';
    if (name === 'br') {
      if (cell !== undefined) cell += ' ';
      else text += '\n';
    } else if (name === 'table') {
      if (opening) {
        endBlock(false);
        table = [];
      } else if (table) {
        const rows = table.filter((cells) => cells.some((value) => value !== ''));
        if (rows.length > 0) blocks.push({ kind: 'table', rows });
        table = undefined;
      }
    } else if (name === 'tr' && table) {
      if (opening) row = [];
      else if (row) {
        table.push(row);
        row = undefined;
      }
    } else if ((name === 'td' || name === 'th') && row) {
      if (opening) cell = '';
      else {
        row.push(tidyLine(cell ?? ''));
        cell = undefined;
      }
    } else if (cell !== undefined) {
      // Paragraphs inside a table cell are words of that cell.
      if (name === 'p' && !opening) cell += ' ';
    } else if (/^h[1-6]$/.test(name)) {
      endBlock(false);
      headingLevel = opening ? Number(name.slice(1)) : undefined;
    } else if (name === 'ul' || name === 'ol') {
      endBlock(listDepth > 0);
      listDepth = Math.max(0, listDepth + (opening ? 1 : -1));
    } else if (name === 'li') {
      endBlock(listDepth > 0 && !opening);
    } else if (name === 'p' || name === 'div' || name === 'blockquote') {
      if (!opening) endBlock(listDepth > 0);
      else if (listDepth === 0) endBlock(false);
    } else if (name === 'pre') {
      if (opening) {
        endBlock(false);
        inPre = true;
      } else {
        const value = endText();
        inPre = false;
        if (value !== '') blocks.push({ kind: 'code', text: value });
      }
    }
  }
  endBlock(false);
  return blocks;
}

/** A line's identity across pages: page numbers and dates differ, the rest repeats. */
const lineKey = (line: string) => tidyLine(line).toLowerCase().replace(/\d+/g, '#');

/** A line that is only a page number: "7", "- 7 -", "Page 7", "7 of 12", "7/12". */
const PAGE_NUMBER = /^(?:page\s*)?[-–—]?\s*#\s*[-–—]?(?:\s*(?:of|\/)\s*#)?$/;

/**
 * Pages without their running headers and footers: lines at the top or bottom of at least half
 * of the pages (from 3 pages up), and page numbers. They repeat on every page and would only
 * add noise to every passage. Lines are strings, or anything `text` reads a string from.
 */
export function removeRunningLines<T = string>(
  pages: readonly (readonly T[])[],
  options: { readonly edge?: number; readonly text?: (line: T) => string } = {},
): T[][] {
  const { edge = 2, text = String } = options;
  const edges = (lines: readonly T[]) => {
    const filled = lines
      .map((line, index) => ({ line: text(line), index }))
      .filter(({ line }) => line.trim() !== '');
    return [...filled.slice(0, edge), ...filled.slice(-edge)];
  };
  const seen = new Map<string, number>();
  if (pages.length >= 3) {
    for (const lines of pages) {
      for (const key of new Set(edges(lines).map(({ line }) => lineKey(line)))) {
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    }
  }
  const repeated = (key: string) =>
    (seen.get(key) ?? 0) >= Math.max(2, Math.ceil(pages.length / 2));
  return pages.map((lines) => {
    const drop = new Set(
      edges(lines)
        .filter(({ line }) => {
          const key = lineKey(line);
          return PAGE_NUMBER.test(key) || repeated(key);
        })
        .map(({ index }) => index),
    );
    return lines.filter((_, index) => !drop.has(index));
  });
}
