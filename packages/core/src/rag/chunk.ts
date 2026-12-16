import { DOCUMENT_LIMITS } from '@nexus/shared';
import { graphemes } from '../conversation/text';
import { estimateTokens } from '../conversation/tokens';
import { tidyLine, trimLines, type DocumentBlock } from './blocks';

/** How documents are cut into passages (ARCHITECTURE §5.2, §9). */
export const CHUNKING = {
  /** A passage's usual size: enough to make sense alone, small enough to be precise. */
  targetTokens: 500,
  /** No passage goes past this, whatever its block. */
  maxTokens: 800,
  /** A smaller passage takes in the next section, or joins a neighbour, when they fit. */
  minTokens: 80,
  /** Characters, well within what the database takes for one passage. */
  maxChars: 6000,
} as const;

export type ChunkingOptions = Partial<Record<keyof typeof CHUNKING, number>>;

/** One passage, ready to be indexed (`document_chunks`, DATABASE_DESIGN §3.4). */
export interface PreparedChunk {
  readonly ordinal: number;
  /**
   * The document's own text, so a citation quotes it as written: `documentText` from
   * `charStart` to `charEnd`, except that a later part of a long table repeats its header.
   */
  readonly content: string;
  readonly tokenCount: number;
  /** The pages it spans, when the format has pages (PDF). */
  readonly pageStart: number | null;
  readonly pageEnd: number | null;
  /**
   * The headings all of its text sits under: "2 Methods › 2.1 Data". Search and embeddings use
   * it too. Headings within the passage's own stretch of the document are in its content.
   */
  readonly headingPath: string | null;
  /** Where it lies in the document's text (`documentText`). */
  readonly charStart: number;
  readonly charEnd: number;
}

/** The document's text, as passages point into it, with where each block lies. */
export interface DocumentText {
  readonly text: string;
  readonly ranges: readonly { readonly start: number; readonly end: number }[];
}

const MAX_HEADING_PATH = 500;
/** A longer "heading" is a paragraph set in large type, not a title to file passages under. */
const MAX_HEADING_CHARS = 300;
const SEPARATOR = '\n\n';
const SEPARATOR_TOKENS = estimateTokens(SEPARATOR);
const LEADING_BLANK_LINES = /^(?:[\p{Zs}\t]*\n)+/u;
/** Made on first use, as in conversation/text.ts: not at the Worker's startup. */
let sentences: Intl.Segmenter | undefined;

/** A table as Markdown, its first row the header. */
export function renderTable(rows: readonly (readonly string[])[]): string {
  return tableLines(rows).join('\n');
}

function tableLines(rows: readonly (readonly string[])[]): string[] {
  const [header = [], ...body] = rows;
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 1);
  const cell = (value: string | undefined) => tidyLine(value ?? '').replace(/\|/g, '\\|');
  const line = (cells: readonly string[]) =>
    `| ${Array.from({ length: width }, (_, index) => cell(cells[index])).join(' | ')} |`;
  return [line(header), `|${' --- |'.repeat(width)}`, ...body.map(line)];
}

/** A block's text, as passages and `documentText` hold it. */
function blockText(block: DocumentBlock): string {
  if (block.kind === 'table') return renderTable(block.rows);
  return block.kind === 'code' ? trimLines(block.text) : block.text.trim();
}

function isEmpty(block: DocumentBlock): boolean {
  return block.kind === 'table'
    ? !block.rows.some((row) => row.some((cell) => cell.trim() !== ''))
    : blockText(block) === '';
}

/** The text of the blocks, one after another with a blank line between; empty ones add none. */
export function documentText(blocks: readonly DocumentBlock[]): DocumentText {
  let text = '';
  const ranges: { start: number; end: number }[] = [];
  for (const block of blocks) {
    if (isEmpty(block)) {
      ranges.push({ start: text.length, end: text.length });
      continue;
    }
    if (text !== '') text += SEPARATOR;
    const start = text.length;
    text += blockText(block);
    ranges.push({ start, end: text.length });
  }
  return { text, ranges };
}

/** A heading that passages sit under: one object, so that two headings with one title differ. */
interface Heading {
  readonly level: number;
  readonly text: string;
}

/** A stretch of one block: what passages are made of. */
interface Piece {
  readonly text: string;
  readonly tokens: number;
  /** Where it lies in `documentText`. */
  readonly start: number;
  readonly end: number;
  readonly page: number | undefined;
  /** The headings it sits under; a heading's own path ends with itself. */
  readonly path: readonly Heading[];
  /** Its block's index. */
  readonly block: number;
  /** The heading it is, when it is one. */
  readonly heading?: Heading;
  /** For part of a long table: its rows, without the header its text repeats. */
  readonly rows?: string;
}

type PieceBase = Pick<Piece, 'page' | 'path' | 'block'>;

interface Limits {
  readonly targetTokens: number;
  readonly maxTokens: number;
  readonly minTokens: number;
  readonly maxChars: number;
}

/** A passage's size, in estimated tokens and in characters. */
interface Size {
  readonly tokens: number;
  readonly chars: number;
}

/**
 * What `piece` adds to a passage after `previous`: a blank line and its text, or within one
 * block the document's own spacing; a further part of a table, under its header, adds its rows.
 */
function addition(previous: Piece | undefined, piece: Piece, text: string): string {
  if (!previous) return piece.text;
  if (previous.block !== piece.block) return SEPARATOR + piece.text;
  if (piece.rows !== undefined) {
    return previous.rows === undefined ? SEPARATOR + piece.text : `\n${piece.rows}`;
  }
  return text.slice(previous.end, piece.start) + piece.text;
}

function joinPieces(pieces: readonly Piece[], text: string): string {
  return pieces.map((piece, index) => addition(pieces[index - 1], piece, text)).join('');
}

function measure(pieces: readonly Piece[], text: string): Size {
  let tokens = 0;
  let chars = 0;
  pieces.forEach((piece, index) => {
    const added = addition(pieces[index - 1], piece, text);
    tokens += estimateTokens(added);
    chars += added.length;
  });
  return { tokens, chars };
}

/** A block's text cut into pieces between `units` (offsets within it), each within `limits`. */
function packUnits(
  units: readonly { readonly text: string; readonly index: number }[],
  offset: number,
  limits: Limits,
  base: PieceBase,
  code: boolean,
): Piece[] {
  const pieces: Piece[] = [];
  let parts: { readonly text: string; readonly index: number }[] = [];
  let tokens = 0;
  let chars = 0;
  const flush = () => {
    const first = parts[0];
    if (first) {
      const raw = parts.map((part) => part.text).join('');
      // Prose is trimmed; code keeps the indent of its first line.
      const lead = code ? raw.replace(LEADING_BLANK_LINES, '') : raw.trimStart();
      const value = lead.trimEnd();
      if (value !== '') {
        const start = offset + first.index + raw.length - lead.length;
        pieces.push({
          ...base,
          text: value,
          tokens: estimateTokens(value),
          start,
          end: start + value.length,
        });
      }
    }
    parts = [];
    tokens = 0;
    chars = 0;
  };
  for (const unit of units) {
    const unitTokens = estimateTokens(unit.text);
    if (unitTokens > limits.maxTokens || unit.text.length > limits.maxChars) {
      // A unit too long on its own (a sentence without an end, a line of a minified file):
      // cut it by words, and a word by characters.
      flush();
      for (const part of splitLong(unit.text, unit.index, limits)) {
        parts = [part];
        flush();
      }
      continue;
    }
    if (
      parts.length > 0 &&
      (tokens + unitTokens > limits.targetTokens || chars + unit.text.length > limits.maxChars)
    ) {
      flush();
    }
    parts.push(unit);
    tokens += unitTokens;
    chars += unit.text.length;
  }
  flush();
  return pieces;
}

/** A long run of text cut into parts within the limits: by words, or by characters. */
function splitLong(text: string, index: number, limits: Limits): { text: string; index: number }[] {
  const parts: { text: string; index: number }[] = [];
  let current = '';
  let currentIndex = index;
  let tokens = 0;
  const push = () => {
    if (current !== '') parts.push({ text: current, index: currentIndex });
    current = '';
    tokens = 0;
  };
  for (const match of text.matchAll(/\S+\s*/gu)) {
    const word = match[0];
    const wordIndex = index + match.index;
    const wordTokens = estimateTokens(word);
    if (wordTokens > limits.maxTokens || word.length > limits.maxChars) {
      push();
      // No spaces to cut at (a long run of CJK text, say): cut by characters.
      let run = '';
      let runIndex = wordIndex;
      let position = wordIndex;
      for (const character of graphemes(word)) {
        if (
          run !== '' &&
          (estimateTokens(run + character) > limits.targetTokens ||
            run.length + character.length > limits.maxChars)
        ) {
          parts.push({ text: run, index: runIndex });
          run = '';
          runIndex = position;
        }
        run += character;
        position += character.length;
      }
      if (run !== '') parts.push({ text: run, index: runIndex });
      continue;
    }
    if (
      current !== '' &&
      (tokens + wordTokens > limits.targetTokens || current.length + word.length > limits.maxChars)
    ) {
      push();
    }
    if (current === '') currentIndex = wordIndex;
    current += word;
    tokens += wordTokens;
  }
  push();
  return parts;
}

/** Lines of `text`, each with its line break. */
function lineUnits(text: string): { text: string; index: number }[] {
  return [...text.matchAll(/[^\n]*\n?/g)]
    .filter((match) => match[0] !== '')
    .map((match) => ({ text: match[0], index: match.index }));
}

/** A long table in parts: groups of rows, each under the header, so every part reads as one. */
function tablePieces(
  rows: readonly (readonly string[])[],
  start: number,
  limits: Limits,
  base: PieceBase,
): Piece[] {
  const lines = tableLines(rows);
  const head = lines.slice(0, 2).join('\n');
  const headTokens = estimateTokens(head);
  if (headTokens * 4 > limits.maxTokens || head.length * 4 > limits.maxChars) {
    // A header too big to repeat: the table as lines of text.
    return packUnits(lineUnits(lines.join('\n')), start, limits, base, true);
  }
  const pieces: Piece[] = [];
  let group: string[] = [];
  let groupStart = start;
  let groupTokens = 0;
  let groupChars = 0;
  let position = start + head.length + 1;
  const flush = () => {
    if (group.length === 0) return;
    const body = group.join('\n');
    const text = `${head}\n${body}`;
    pieces.push({
      ...base,
      text,
      tokens: estimateTokens(text),
      // The first part covers the header too, which lies just before its rows.
      start: pieces.length === 0 ? start : groupStart,
      end: groupStart + body.length,
      rows: body,
    });
    group = [];
    groupTokens = 0;
    groupChars = 0;
  };
  for (const line of lines.slice(2)) {
    const lineStart = position;
    position += line.length + 1;
    const lineTokens = estimateTokens(line) + 1;
    if (
      headTokens + lineTokens > limits.maxTokens ||
      head.length + line.length + 1 > limits.maxChars
    ) {
      // A row too long to stand under the header (a cell holding pages of text): its text alone.
      flush();
      pieces.push(...packUnits([{ text: line, index: 0 }], lineStart, limits, base, false));
      continue;
    }
    if (
      group.length > 0 &&
      (headTokens + groupTokens + lineTokens > limits.targetTokens ||
        head.length + groupChars + line.length + 1 > limits.maxChars)
    ) {
      flush();
    }
    if (group.length === 0) groupStart = lineStart;
    group.push(line);
    groupTokens += lineTokens;
    groupChars += line.length + 1;
  }
  flush();
  return pieces;
}

/** The pieces of one block, each within the limits. */
function blockPieces(
  block: Exclude<DocumentBlock, { kind: 'heading' }>,
  range: { readonly start: number; readonly end: number },
  limits: Limits,
  base: PieceBase,
): Piece[] {
  const text = blockText(block);
  const tokens = estimateTokens(text);
  if (tokens <= limits.maxTokens && text.length <= limits.maxChars) {
    return [{ ...base, text, tokens, start: range.start, end: range.end }];
  }
  if (block.kind === 'table') return tablePieces(block.rows, range.start, limits, base);
  // Paragraphs by sentences, code by lines.
  const units =
    block.kind === 'code'
      ? lineUnits(text)
      : Array.from(
          (sentences ??= new Intl.Segmenter(undefined, { granularity: 'sentence' })).segment(text),
          ({ segment, index }) => ({ text: segment, index }),
        );
  return packUnits(units, range.start, limits, base, block.kind === 'code');
}

/** The headings at the end of a passage, which belong with the text after them. */
function trailingHeadings(pieces: readonly Piece[]): readonly Piece[] {
  let cut = pieces.length;
  while (cut > 0 && pieces[cut - 1]?.heading !== undefined) cut -= 1;
  return pieces.slice(cut);
}

/**
 * The headings a passage sits under without holding their text: those above its first text,
 * other than the ones the passage itself begins with. Its heading path must keep them.
 */
function context(pieces: readonly Piece[]): readonly Heading[] {
  const first = pieces.find((piece) => piece.heading === undefined);
  if (!first) return [];
  const held = new Set(pieces.map((piece) => piece.heading));
  const end = first.path.findIndex((heading) => held.has(heading));
  return end === -1 ? first.path : first.path.slice(0, end);
}

function startsWith(path: readonly Heading[], prefix: readonly Heading[]): boolean {
  return prefix.every((heading, index) => path[index] === heading);
}

/** The headings two paths share, from the top. */
function commonPath(a: readonly Heading[], b: readonly Heading[]): readonly Heading[] {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length += 1;
  return a.slice(0, length);
}

function headingPath(path: readonly Heading[]): string | null {
  if (path.length === 0) return null;
  const joined = path.map((heading) => tidyLine(heading.text)).join(' › ');
  if (joined.length <= MAX_HEADING_PATH) return joined;
  let tail = joined.slice(-(MAX_HEADING_PATH - 1));
  // Never start with the second half of a character written as a surrogate pair.
  const first = tail.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1);
  return `…${tail}`;
}

/**
 * Passages of a document. A heading goes into the text of the passage that follows it, and
 * starts a new passage unless the one so far is too small to stand alone: then it takes in this
 * section too, as long as no heading it sits under is closed. Paragraphs fill a passage up to
 * the target; a long paragraph is cut between sentences, a long table between rows under its
 * header, and code between lines. A passage still too small then joins a neighbour, under the
 * same rule. No heading a passage's text sits under is lost: each is in its path or its text.
 */
export function chunkBlocks(
  blocks: readonly DocumentBlock[],
  options: ChunkingOptions = {},
): PreparedChunk[] {
  const limits: Limits = {
    targetTokens: options.targetTokens ?? CHUNKING.targetTokens,
    maxTokens: options.maxTokens ?? CHUNKING.maxTokens,
    minTokens: options.minTokens ?? CHUNKING.minTokens,
    maxChars: Math.min(options.maxChars ?? CHUNKING.maxChars, DOCUMENT_LIMITS.maxChunkChars),
  };
  const { text, ranges } = documentText(blocks);
  const groups: Piece[][] = [];
  let current: Piece[] = [];
  let size: Size = { tokens: 0, chars: 0 };
  let stack: readonly Heading[] = [];

  /** Ends the passage. Unless `all`, the headings at its end begin the next one. */
  const flush = (all = false) => {
    const carried = all ? [] : trailingHeadings(current);
    const ended = current.slice(0, current.length - carried.length);
    if (ended.length > 0) groups.push(ended);
    current = [...carried];
    size = measure(current, text);
  };
  const grow = (piece: Piece): Size => {
    const added = addition(current.at(-1), piece, text);
    return { tokens: size.tokens + estimateTokens(added), chars: size.chars + added.length };
  };
  const hasText = () => current.some((piece) => piece.heading === undefined);

  blocks.forEach((block, index) => {
    if (isEmpty(block)) return;
    const range = ranges[index] ?? { start: 0, end: 0 };
    const value = blockText(block);
    if (block.kind === 'heading' && value.length <= MAX_HEADING_CHARS) {
      const heading: Heading = { level: block.level, text: value };
      const under = context(current).at(-1)?.level ?? 0;
      if (hasText() && (size.tokens >= limits.minTokens || heading.level <= under)) flush();
      stack = [...stack.filter((entry) => entry.level < heading.level), heading];
      const piece: Piece = {
        text: value,
        tokens: estimateTokens(value),
        start: range.start,
        end: range.end,
        page: block.page,
        path: stack,
        block: index,
        heading,
      };
      size = grow(piece);
      current.push(piece);
      return;
    }
    // Room for the headings waiting for this text, unless they are too long to share a passage.
    let held = measure(trailingHeadings(current), text);
    if (held.tokens * 4 > limits.maxTokens || held.chars * 4 > limits.maxChars) {
      flush(true);
      held = { tokens: 0, chars: 0 };
    }
    const room: Limits =
      held.chars === 0
        ? limits
        : {
            ...limits,
            targetTokens: Math.min(
              limits.targetTokens,
              limits.maxTokens - held.tokens - SEPARATOR_TOKENS,
            ),
            maxTokens: limits.maxTokens - held.tokens - SEPARATOR_TOKENS,
            maxChars: limits.maxChars - held.chars - SEPARATOR.length,
          };
    const body =
      block.kind === 'heading'
        ? { kind: 'paragraph' as const, text: block.text, page: block.page }
        : block;
    for (const piece of blockPieces(body, range, room, {
      page: block.page,
      path: stack,
      block: index,
    })) {
      let next = grow(piece);
      if (hasText() && (next.tokens > limits.targetTokens || next.chars > limits.maxChars)) {
        flush();
        next = grow(piece);
      }
      size = next;
      current.push(piece);
    }
  });
  flush(true);

  // A passage too small to stand alone joins the one before it, or else the one after it.
  const small = (pieces: readonly Piece[]) => measure(pieces, text).tokens < limits.minTokens;
  const canJoin = (first: readonly Piece[], second: readonly Piece[]) => {
    const together = measure([...first, ...second], text);
    if (together.tokens > limits.maxTokens || together.chars > limits.maxChars) return false;
    const under = context(first);
    return second.every((piece) => piece.heading !== undefined || startsWith(piece.path, under));
  };
  const passages: Piece[][] = [];
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index] ?? [];
    const previous = passages.at(-1);
    const next = groups[index + 1];
    if (small(group)) {
      if (previous && canJoin(previous, group)) {
        passages[passages.length - 1] = [...previous, ...group];
        continue;
      }
      if (next && canJoin(group, next)) {
        groups[index + 1] = [...group, ...next];
        continue;
      }
    }
    passages.push(group);
  }

  return passages.map((pieces, ordinal) => {
    const content = joinPieces(pieces, text);
    const texts = pieces.filter((piece) => piece.heading === undefined);
    const path = (texts.length > 0 ? texts : pieces)
      .map((piece) => piece.path)
      .reduce((shared, next) => commonPath(shared, next));
    const pages = pieces.flatMap((piece) => (piece.page === undefined ? [] : [piece.page]));
    return {
      ordinal,
      content,
      tokenCount: estimateTokens(content),
      pageStart: pages.length > 0 ? pages.reduce((low, page) => Math.min(low, page)) : null,
      pageEnd: pages.length > 0 ? pages.reduce((high, page) => Math.max(high, page)) : null,
      headingPath: headingPath(path),
      charStart: pieces[0]?.start ?? 0,
      charEnd: pieces.at(-1)?.end ?? 0,
    };
  });
}
