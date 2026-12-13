import { isListItem, joinLines, removeRunningLines, tidyLine, type DocumentBlock } from './blocks';

/**
 * PDF pages as blocks. A PDF holds no paragraphs or headings, only runs of text placed on the
 * page: pdf.js reads them (in the browser, ARCHITECTURE §5.2), and this file rebuilds the lines,
 * then the headings (larger type than the body text) and the paragraphs (lines close together).
 */

/** A run of text on a page, as pdf.js gives it (`getTextContent`). */
export interface PdfTextItem {
  readonly str: string;
  /** [a, b, c, d, e, f]: the font's scale and slant, then (e, f), from the page's bottom left. */
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly hasEOL?: boolean;
}

/** One line of a page. */
export interface PdfLine {
  readonly text: string;
  /** The font size most of its letters have, in points. */
  readonly size: number;
  /** Its baseline's distance from the bottom of the page, and its start from the left. */
  readonly y: number;
  readonly x: number;
}

/** Sizes within half a point count as one, as printing tools round them. */
const round = (size: number) => Math.round(size * 2) / 2;

/** The key with the largest count. */
function commonest(counts: ReadonlyMap<number, number>): number {
  let best = 0;
  let bestCount = -1;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

/**
 * The lines of a page from its runs of text. A run starts a new line when the one before it
 * ended one, or when it sits lower or higher by more than half its size (a superscript stays).
 * A space goes between runs with a visible gap, where neither brings its own.
 */
export function pdfLines(items: readonly PdfTextItem[]): PdfLine[] {
  const lines: PdfLine[] = [];
  let parts: string[] = [];
  let sizes = new Map<number, number>();
  let y = 0;
  let x = 0;
  let right = 0;
  let lineSize = 0;
  const end = () => {
    const text = tidyLine(parts.join(''));
    if (text !== '') lines.push({ text, size: commonest(sizes), y, x });
    parts = [];
    sizes = new Map();
  };
  for (const item of items) {
    const [, , c = 0, d = 0, left = 0, baseline = 0] = item.transform;
    const size = Math.hypot(c, d) || item.height;
    if (parts.length > 0 && Math.abs(baseline - y) > Math.max(size, lineSize, 1) / 2) end();
    if (parts.length === 0) {
      y = baseline;
      x = left;
      right = left;
      lineSize = 0;
    }
    lineSize = Math.max(lineSize, size);
    const previous = parts.at(-1) ?? '';
    if (
      parts.length > 0 &&
      left - right > size * 0.15 &&
      !/\s$/u.test(previous) &&
      !/^\s/u.test(item.str)
    ) {
      parts.push(' ');
    }
    parts.push(item.str);
    if (item.width > 0) right = left + item.width;
    const letters = item.str.replace(/\s/gu, '').length;
    if (letters > 0) sizes.set(round(size), (sizes.get(round(size)) ?? 0) + letters);
    if (item.hasEOL) end();
  }
  end();
  return lines;
}

/** Larger than the body text by this much, a short line is a heading. */
const HEADING_SCALE = 1.15;
const MAX_HEADING_CHARS = 150;

/** The size most letters in the document have: its body text. */
function bodySize(pages: readonly (readonly PdfLine[])[]): number {
  const letters = new Map<number, number>();
  for (const line of pages.flat()) {
    letters.set(round(line.size), (letters.get(round(line.size)) ?? 0) + line.text.length);
  }
  return commonest(letters);
}

/** The usual distance between two lines of body text on a page. */
function lineSpacing(lines: readonly PdfLine[], body: number): number {
  const isBody = (line: PdfLine) => Math.abs(line.size - body) <= body * 0.1;
  const gaps: number[] = [];
  lines.forEach((line, index) => {
    const previous = lines[index - 1];
    const gap = previous ? previous.y - line.y : 0;
    if (previous && gap > 0 && isBody(previous) && isBody(line)) gaps.push(gap);
  });
  gaps.sort((a, b) => a - b);
  // The lower middle: paragraph gaps are the larger ones.
  return gaps[Math.floor((gaps.length - 1) / 2)] ?? body * 1.2;
}

/** A gap this many times the line spacing ends a paragraph. */
const PARAGRAPH_GAP = 1.3;

/**
 * The blocks of a PDF from its pages' lines. Running headers, footers and page numbers go
 * first. A short line in larger type than the body is a heading, its level by its size among
 * the heading sizes; other lines form paragraphs, which end at a wider gap, a jump to a new
 * column, a change of size or a list item. Every block keeps its page number.
 */
export function pdfBlocks(pages: readonly (readonly PdfLine[])[]): DocumentBlock[] {
  const kept = removeRunningLines(pages, { text: (line) => line.text });
  const body = bodySize(kept);
  const isHeading = (line: PdfLine) =>
    round(line.size) >= body * HEADING_SCALE &&
    line.text.length <= MAX_HEADING_CHARS &&
    /\p{L}/u.test(line.text) &&
    !/[.,;]$/u.test(line.text);
  const headingSizes = [
    ...new Set(
      kept
        .flat()
        .filter(isHeading)
        .map((line) => round(line.size)),
    ),
  ].sort((a, b) => b - a);
  const level = (line: PdfLine) => Math.min(headingSizes.indexOf(round(line.size)) + 1, 6);

  const blocks: DocumentBlock[] = [];
  kept.forEach((lines, index) => {
    const page = index + 1;
    const spacing = lineSpacing(lines, body);
    let heading: PdfLine[] = [];
    let paragraph: PdfLine[] = [];
    const endHeading = () => {
      const [first] = heading;
      if (first) {
        const text = joinLines(heading.map((line) => line.text));
        blocks.push({ kind: 'heading', level: level(first), text, page });
      }
      heading = [];
    };
    const endParagraph = () => {
      if (paragraph.length > 0) {
        blocks.push({
          kind: 'paragraph',
          text: joinLines(paragraph.map((line) => line.text)),
          page,
        });
      }
      paragraph = [];
    };
    lines.forEach((line, position) => {
      const previous = lines[position - 1];
      const gap = previous ? previous.y - line.y : 0;
      if (isHeading(line)) {
        endParagraph();
        // A heading over two lines, in one size, stays one heading.
        const first = heading[0];
        if (first && (round(first.size) !== round(line.size) || gap > first.size * 2)) endHeading();
        heading.push(line);
        return;
      }
      endHeading();
      const first = paragraph[0];
      // A line above the one before starts a new column.
      if (
        first &&
        (gap > spacing * PARAGRAPH_GAP ||
          gap < 0 ||
          Math.abs(line.size - first.size) > body * 0.15 ||
          isListItem(line.text))
      ) {
        endParagraph();
      }
      paragraph.push(line);
    });
    endHeading();
    endParagraph();
  });
  return blocks;
}
