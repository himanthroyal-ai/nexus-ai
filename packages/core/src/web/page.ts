/**
 * Reading a web page (ARCHITECTURE §9, Research). The Worker fetches the page (only a public
 * address, address.ts) and streams its HTML through `HTMLRewriter`, which tells the builder
 * below as each element it watches (PAGE_ELEMENTS) opens and closes, and passes on the text in
 * between. The builder keeps the readable text as blocks, the same blocks a document is made of,
 * so a page is cleaned and cut into passages like one (SECURITY §6): hidden characters out,
 * chat-template tokens defused, and passages that read like instructions to an AI marked.
 *
 * HTML lets a page leave out some end tags (`</p>`, `</li>`, `</td>`, and minified pages do).
 * The rewriter closes such an element only when its parent closes; a browser closes it where
 * the next one starts. The builder closes it there too, wherever it can be sure a browser would:
 * otherwise text after a hidden paragraph left open would be lost with it.
 */
import {
  markdownBlocks,
  plainTextBlocks,
  tidyLine,
  trimLines,
  type DocumentBlock,
} from '../rag/blocks';
import type { PreparedChunk } from '../rag/chunk';
import { decodeHtmlEntities } from '../rag/entities';
import { normalizeUntrustedLine } from '../rag/normalize';
import { prepareDocument } from '../rag/prepare';
import type { AddressRefusal } from './address';
import { cutTo, MAX_SNIPPET_CHARS, MAX_TITLE_CHARS, publishedDay } from './search';
import { canonicalUrl, siteOf, titleWithoutSite } from './url';

export const PAGE_LIMITS = {
  /** Redirects followed, each to an address checked again. */
  maxRedirects: 3,
  /** The most of a page's bytes read: a page's text comes well before this. */
  maxBytes: 2_000_000,
  /** The most readable text kept, in characters: about 15,000 tokens. */
  maxChars: 60_000,
  /** One page's time, redirects included. */
  timeoutMs: 10_000,
} as const;

/** The text inside a page's main content must reach this to stand for the whole page. */
const MIN_MAIN_CHARS = 400;

/** Elements open at once, at most: a page nested deeper is read no further. */
const MAX_OPEN_ELEMENTS = 256;

/**
 * How far down the open elements an opening one looks for one it closes. Past it, the element is
 * left open: text after it may stay hidden with it, but hidden text never shows.
 */
const MAX_IMPLIED_LOOKBACK = 32;

/**
 * Calls from the rewriter in one page, at most: an element opening or closing, or a piece of text.
 * Each costs the Worker time, so a page of markup with little text is read no further.
 */
const MAX_PAGE_EVENTS = 50_000;

/** The most of a `<title>` read, as written. */
const MAX_TITLE_SOURCE = 1_000;

export type WebPageErrorCode =
  /** The address, or one a redirect named, isn't a public page (address.ts). */
  | 'blocked'
  /** More redirects than PAGE_LIMITS.maxRedirects. */
  | 'redirects'
  /** The site answered with an error, or redirected nowhere. */
  | 'status'
  /** Not HTML or plain text. */
  | 'unsupported'
  /** No readable text: a page drawn by scripts, or one that is only pictures. */
  | 'empty'
  /** No answer in PAGE_LIMITS.timeoutMs. */
  | 'timeout'
  /** The connection failed. */
  | 'unavailable'
  /** The caller gave up. */
  | 'cancelled';

/** A page that couldn't be read. `message` is for logs only. */
export class WebPageError extends Error {
  override readonly name = 'WebPageError';
  readonly code: WebPageErrorCode;
  /** The site's HTTP status, when it gave one. */
  readonly status: number | undefined;
  /** For `blocked`: why the address was refused. */
  readonly refusal: AddressRefusal | undefined;

  constructor(
    code: WebPageErrorCode,
    message: string,
    options?: { status?: number | undefined; refusal?: AddressRefusal; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.status = options?.status;
    this.refusal = options?.refusal;
  }
}

export function isWebPageError(error: unknown): error is WebPageError {
  return error instanceof WebPageError;
}

/** A page's text and what it says of itself, as written: nothing in it is trusted yet. */
export interface ExtractedPage {
  readonly title: string;
  readonly description?: string | undefined;
  /** When it says it was published, in any form `Date.parse` reads. */
  readonly publishedAt?: string | undefined;
  /** Its `lang`: "en-GB". */
  readonly language?: string | undefined;
  readonly blocks: readonly DocumentBlock[];
  /** The page was longer than the limits: only its start was read. */
  readonly truncated: boolean;
}

/** Meta tags naming when a page was published, most trusted first. */
const PUBLISHED_META = [
  'article:published_time',
  'datepublished',
  'citation_publication_date',
  'citation_date',
  'dc.date.issued',
  'dc.date',
  'date',
  'pubdate',
  'publish-date',
  'parsely-pub-date',
  'sailthru.date',
];

const words = (...lists: string[]): ReadonlySet<string> => new Set(lists.join(' ').split(' '));

/** Elements that never hold anything: `<br>`, `<img>`. */
const VOID = words(
  'area base basefont bgsound br col embed frame hr image img input keygen link meta param',
  'source track wbr',
);

/**
 * HTML's special elements that hold something. Where one is open, a new list item doesn't
 * close one opened before it, and some of them shut in a paragraph too (P_SCOPE).
 */
const SPECIAL = words(
  'address applet article aside blockquote body button caption center colgroup dd details dir',
  'div dl dt fieldset figcaption figure footer form frameset h1 h2 h3 h4 h5 h6 head header',
  'hgroup html iframe li listing main marquee menu nav noembed noframes noscript object ol p',
  'plaintext pre script search section select style summary table tbody td template textarea',
  'tfoot th thead title tr ul xmp',
);

/**
 * Elements whose text a reader doesn't see as the page's content: code and styles; drawings,
 * players and frames (their text is for browsers that can't show them); controls, menus and
 * navigation; the page's footer; and its title, which is read apart. A form is read: some sites
 * wrap their whole page in one.
 */
const SKIPPED = words(
  'applet audio button canvas datalist footer iframe math menu nav noembed noframes noscript',
  'object script select style svg template textarea title video',
);

/**
 * ARIA roles of the same furniture, and of a work's endnotes and bibliography, which list its
 * sources rather than say anything. `complementary` too, outside the main content.
 */
const SKIPPED_ROLES = words(
  'alertdialog banner contentinfo dialog doc-bibliography doc-endnotes menu menubar navigation',
  'search',
);

/**
 * Classes of text only screen readers hear, of tables of contents, and on Wikipedia (in every
 * language) of "[edit]" links, menus (the other languages, the page's tools), navigation boxes,
 * what isn't printed, the notes and references at the end, the lines that send readers to other
 * articles ("This article is about…"), notices about the article itself, its categories and the
 * boxes that point to sister projects. The notes and references match a question's words as
 * well as the article does, so a reader that kept them would spend its room on them.
 * `reference` too, on a footnote mark (`sup`).
 */
const SKIPPED_CLASSES = words(
  'ambox catlinks hatnote mw-editsection mw-jump-link mw-portlet mw-references-wrap navbox',
  'noprint refbegin references reflist screen-reader-text sistersitebox sr-only toc',
  'vector-dropdown visually-hidden',
);

/** A style that hides an element. */
const HIDDEN_STYLE =
  /(?:^|[;\s])(?:display\s*:\s*none|(?:content-)?visibility\s*:\s*hidden)(?![\w-])/i;

/** Elements that are a block of text of their own. */
const BLOCKS = words(
  'address article aside blockquote caption center details dd dialog div dl dt fieldset',
  'figcaption figure form header hgroup legend main p search section summary table tr xmp',
);
const HEADING = /^h[1-6]$/;
const LISTS = words('dir ol ul');
const PREFORMATTED = words('listing pre');
const PARAGRAPHS = words('p');
const LIST_ITEMS = words('li');
const DEFINITIONS = words('dd dt');
const CELLS = words('td th');
const ROWS = words('tr');
const TABLE_SECTIONS = words('tbody tfoot thead');

/**
 * Start tags before which an open paragraph closes (HTML's "close a p element"). A table is left
 * out: it closes one only in pages that declare themselves standard.
 */
const CLOSES_P = words(
  'address article aside blockquote center dd details dialog dir div dl dt fieldset figcaption',
  'figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p',
  'plaintext pre search section summary ul xmp',
);

/** What a paragraph isn't closed across: HTML's "button scope", and drawings, formulas, lists. */
const P_SCOPE = words(
  'applet button caption html marquee math object select svg table td template th',
);

/** The special elements a new list item looks past for an open one. */
const ITEM_PASSES = words('address div p');

/** What a table's cells, rows and sections aren't closed across: HTML's "table scope". */
const TABLE_SCOPE = words('html table template');

const stopsParagraph = (tag: string) => P_SCOPE.has(tag);
const stopsItem = (tag: string) =>
  (SPECIAL.has(tag) && !ITEM_PASSES.has(tag)) || tag === 'svg' || tag === 'math';
const stopsTablePart = (tag: string) => TABLE_SCOPE.has(tag);

/**
 * The elements the builder needs to hear about, as a selector for `HTMLRewriter`: those it keeps
 * track of by name, and any that may be hidden, have a role or have a class it leaves out.
 */
export const PAGE_ELEMENTS = [
  ...new Set([
    ...SPECIAL,
    ...SKIPPED,
    ...BLOCKS,
    ...LISTS,
    ...PREFORMATTED,
    ...CLOSES_P,
    'br',
    'hr',
    'meta',
    'time',
  ]),
  '[hidden]',
  '[aria-hidden]',
  '[style*="none" i]',
  '[style*="hidden" i]',
  '[role]',
  ...[...SKIPPED_CLASSES, 'reference'].map((name) => `.${name}`),
].join(', ');

/** The first word of an attribute, in lower case: an element's role. */
function firstWord(value: string | null): string | undefined {
  const word = value?.trim().toLowerCase().split(/\s+/)[0];
  return word === '' ? undefined : word;
}

/** Reads one of an element's attributes, as written: null when it has none. */
export type ReadAttribute = (name: string) => string | null;

/** Whether a reader doesn't see an element's text as the page's content (SKIPPED). */
function hides(
  tag: string,
  role: string | undefined,
  attribute: ReadAttribute,
  inMain: boolean,
): boolean {
  if (SKIPPED.has(tag)) return true;
  if ((tag === 'aside' || role === 'complementary') && !inMain) return true;
  if (tag === 'dialog' && attribute('open') === null) return true;
  if (role !== undefined && SKIPPED_ROLES.has(role)) return true;
  // Found by searching the page: Wikipedia's collapsed sections on phones.
  const hidden = attribute('hidden');
  if (hidden !== null && hidden.trim().toLowerCase() !== 'until-found') return true;
  if (attribute('aria-hidden')?.trim().toLowerCase() === 'true') return true;
  if (HIDDEN_STYLE.test(attribute('style') ?? '')) return true;
  return (attribute('class') ?? '')
    .split(/\s+/)
    .some((name) => SKIPPED_CLASSES.has(name) || (name === 'reference' && tag === 'sup'));
}

/**
 * What `HTMLRewriter` tells about a page as it streams past, turned into blocks. The Worker
 * calls it for the elements PAGE_ELEMENTS selects (apps/api/src/web/page.ts) and for the text
 * between them, which arrives in pieces with its entities still written as in the page.
 */
export interface PageTextBuilder {
  /**
   * An element opens; `attribute` reads its attributes during this call only. Returns what to
   * call when it closes (at its end tag; at once for one without, as `<svg/>`), or undefined
   * when its end changes nothing.
   */
  open(tag: string, attribute: ReadAttribute): (() => void) | undefined;
  text(chunk: string): void;
  /** The builder has all it will keep (PAGE_LIMITS, MAX_PAGE_EVENTS): reading can stop. */
  readonly full: boolean;
  finish(truncated?: boolean): ExtractedPage;
}

interface OpenElement {
  readonly tag: string;
  /** What to do when it closes, in the order it was set up: they run backwards. */
  readonly ends: readonly (() => void)[];
  closed: boolean;
}

export function pageTextBuilder(maxChars: number = PAGE_LIMITS.maxChars): PageTextBuilder {
  const blocks: { readonly block: DocumentBlock; readonly size: number; readonly main: boolean }[] =
    [];
  /** The elements open, outermost first, as a browser would have them. */
  const elements: OpenElement[] = [];
  const meta = new Map<string, string>();
  let text = '';
  let kind: 'paragraph' | 'heading' | 'item' = 'paragraph';
  let level = 1;
  let textInMain = false;
  /** A `<br>` came, and only spaces since: another one starts a new block. */
  let lineBroken = false;
  let listDepth = 0;
  let preDepth = 0;
  let skipped = 0;
  let mainDepth = 0;
  let chars = 0;
  let events = 0;
  let full = false;
  let title = '';
  let titleOpen = false;
  let titleSeen = false;
  let firstTime: string | undefined;
  let lang: string | undefined;

  /** The text so far becomes a block, when it holds any. */
  const flush = () => {
    const raw = text;
    text = '';
    lineBroken = false;
    if (full || raw.trim() === '') return;
    const blockKind = kind;
    const inMain = textInMain;
    kind = 'paragraph';
    textInMain = false;
    const decoded = decodeHtmlEntities(raw);
    let block: DocumentBlock;
    let size: number;
    if (preDepth > 0) {
      const code = trimLines(decoded.replace(/\r\n?/g, '\n'));
      if (code === '') return;
      block = { kind: 'code', text: code };
      size = code.length;
    } else {
      // A row whose last cells were empty ends in bars.
      const line = tidyLine(decoded.replace(/[\r\n]+/g, ' ')).replace(/(?:\s*\|)+$/, '');
      if (line === '') return;
      const indent = '  '.repeat(Math.max(0, listDepth - 1));
      if (blockKind === 'heading') block = { kind: 'heading', level, text: line };
      else if (blockKind === 'item') block = { kind: 'paragraph', text: `${indent}- ${line}` };
      else block = { kind: 'paragraph', text: line };
      size = line.length;
    }
    blocks.push({ block, size, main: inMain });
    chars += size;
    if (chars >= maxChars) full = true;
  };

  /** A block opens or closes; in preformatted text, a line. */
  const boundary = () => {
    if (preDepth === 0) flush();
    else if (text !== '' && !text.endsWith('\n')) text += '\n';
  };

  /** The end of a heading or a list item: what follows is a paragraph. */
  const endBlock = () => {
    flush();
    kind = 'paragraph';
  };

  /** Closes `element`, and first what is still open inside it. */
  const close = (element: OpenElement) => {
    if (element.closed) return;
    const index = elements.lastIndexOf(element);
    const closing = index < 0 ? [element] : elements.splice(index).reverse();
    for (const entry of closing) {
      entry.closed = true;
      for (const end of [...entry.ends].reverse()) end();
    }
  };

  /** Closes the nearest open element named in `targets`, unless one that `stops` comes first. */
  const closeNearest = (targets: ReadonlySet<string>, stops: (tag: string) => boolean) => {
    const lowest = Math.max(0, elements.length - MAX_IMPLIED_LOOKBACK);
    for (let index = elements.length - 1; index >= lowest; index -= 1) {
      const element = elements[index];
      if (element === undefined) return;
      if (targets.has(element.tag)) {
        close(element);
        return;
      }
      if (stops(element.tag)) return;
    }
  };

  /** Closes what a browser closes before `tag` opens: the end tags HTML lets a page leave out. */
  const closeImplied = (tag: string) => {
    if (tag === 'li') closeNearest(LIST_ITEMS, stopsItem);
    else if (DEFINITIONS.has(tag)) closeNearest(DEFINITIONS, stopsItem);
    if (CLOSES_P.has(tag)) closeNearest(PARAGRAPHS, stopsParagraph);
    const section = TABLE_SECTIONS.has(tag);
    if (section || ROWS.has(tag) || CELLS.has(tag)) closeNearest(CELLS, stopsTablePart);
    if (section || ROWS.has(tag)) closeNearest(ROWS, stopsTablePart);
    if (section) closeNearest(TABLE_SECTIONS, stopsTablePart);
  };

  /** One more call from the rewriter: false once the builder wants no more. */
  const heard = () => {
    events += 1;
    if (events > MAX_PAGE_EVENTS) full = true;
    return !full;
  };

  const readMeta = (name: string | null, content: string | null) => {
    const key = name?.trim().toLowerCase();
    const value = content?.trim();
    if (key && value && !meta.has(key)) meta.set(key, value);
  };

  /** An element without content, outside anything skipped. */
  const empty = (tag: string, attribute: ReadAttribute) => {
    if (tag === 'br') {
      // Two in a row, as old pages separate paragraphs: a new block.
      if (lineBroken && preDepth === 0) flush();
      else {
        text += '\n';
        lineBroken = true;
      }
    } else if (tag === 'hr') {
      boundary();
    } else if (tag === 'meta') {
      const name = attribute('name') ?? attribute('property') ?? attribute('itemprop');
      readMeta(name, attribute('content'));
    }
  };

  /**
   * Sets up what an element outside anything skipped means for the text, as it opens; what
   * undoes it when it closes goes into `ends`.
   */
  const start = (tag: string, attribute: ReadAttribute, ends: (() => void)[]) => {
    const role = firstWord(attribute('role'));
    if (tag === 'html') {
      const value = attribute('lang')?.trim() ?? '';
      if (lang === undefined && value !== '') lang = value;
    } else if (tag === 'time') {
      const datetime = attribute('datetime')?.trim() ?? '';
      if (firstTime === undefined && mainDepth > 0 && datetime !== '') firstTime = datetime;
    } else if (tag === 'title' && !titleSeen) {
      // The page's own title: a drawing's titles are inside something skipped.
      titleSeen = true;
      titleOpen = true;
      ends.push(() => {
        titleOpen = false;
      });
    }
    if (tag === 'main' || tag === 'article' || role === 'main') {
      flush();
      mainDepth += 1;
      ends.push(() => {
        flush();
        mainDepth -= 1;
      });
    }
    if (HEADING.test(tag)) {
      flush();
      kind = 'heading';
      level = Number(tag.slice(1));
      ends.push(endBlock);
    } else if (BLOCKS.has(tag)) {
      boundary();
      ends.push(boundary);
    } else if (LISTS.has(tag)) {
      flush();
      listDepth += 1;
      ends.push(() => {
        flush();
        listDepth -= 1;
      });
    } else if (tag === 'li') {
      flush();
      if (listDepth > 0) kind = 'item';
      ends.push(endBlock);
    } else if (PREFORMATTED.has(tag)) {
      flush();
      preDepth += 1;
      ends.push(() => {
        flush();
        preDepth -= 1;
      });
    } else if (CELLS.has(tag)) {
      // Cells of a row are kept on one line, between bars.
      if (text.trim() !== '') text += ' | ';
    }
    if (hides(tag, role, attribute, mainDepth > 0)) {
      skipped += 1;
      ends.push(() => {
        skipped -= 1;
      });
    }
  };

  return {
    open(name, attribute) {
      if (!heard()) return undefined;
      const tag = name.toLowerCase();
      closeImplied(tag);
      if (VOID.has(tag)) {
        if (skipped === 0) empty(tag, attribute);
        return undefined;
      }
      if (elements.length >= MAX_OPEN_ELEMENTS) {
        full = true;
        return undefined;
      }
      const ends: (() => void)[] = [];
      // Inside something skipped, only where elements open and close matters.
      if (skipped === 0) start(tag, attribute, ends);
      if (ends.length === 0 && !SPECIAL.has(tag)) return undefined;
      const element: OpenElement = { tag, ends, closed: false };
      elements.push(element);
      return () => {
        events += 1;
        close(element);
      };
    },
    text(chunk) {
      if (!heard()) return;
      if (titleOpen) {
        if (title.length < MAX_TITLE_SOURCE) title += chunk;
        return;
      }
      if (skipped > 0) return;
      text += chunk;
      if (/\S/.test(chunk)) {
        lineBroken = false;
        if (mainDepth > 0) textInMain = true;
      }
    },
    get full() {
      return full;
    },
    finish(truncated = false) {
      flush();
      const mainBlocks = blocks.filter((entry) => entry.main);
      const mainChars = mainBlocks.reduce((sum, entry) => sum + entry.size, 0);
      const kept = mainChars >= MIN_MAIN_CHARS ? mainBlocks : blocks;
      const published = PUBLISHED_META.map((key) => meta.get(key)).find(Boolean) ?? firstTime;
      return {
        title: decodeHtmlEntities(title) || decodeHtmlEntities(meta.get('og:title') ?? ''),
        description: meta.get('description') ?? meta.get('og:description'),
        publishedAt: published,
        language: lang,
        blocks: kept.map((entry) => entry.block),
        truncated: truncated || full,
      };
    },
  };
}

/**
 * A plain-text or Markdown page as blocks, read like a document of its kind (rag/blocks.ts), at
 * most `maxChars` of it. Its first heading is its title.
 */
export function textPage(
  text: string,
  options: { readonly markdown: boolean; readonly truncated: boolean; readonly maxChars?: number },
): ExtractedPage {
  const max = options.maxChars ?? PAGE_LIMITS.maxChars;
  const source = text.length > max ? text.slice(0, max) : text;
  const blocks = options.markdown ? markdownBlocks(source) : plainTextBlocks(source);
  const heading = blocks.find((block) => block.kind === 'heading');
  return {
    title: heading?.kind === 'heading' ? heading.text : '',
    blocks,
    truncated: options.truncated || source !== text,
  };
}

/** A page read, cleaned and cut into passages, ready for a prompt. */
export interface WebPage {
  /** The address the text came from, after redirects, canonical (url.ts). */
  readonly url: string;
  readonly site: string;
  /** One line; the site when the page gave none. */
  readonly title: string;
  readonly description?: string | undefined;
  /** The day it says it was published, `YYYY-MM-DD`. */
  readonly publishedAt?: string | undefined;
  /** ISO 639-1, detected from the text, else the page's own `lang`; null when unsure. */
  readonly language: string | null;
  readonly passages: readonly PreparedChunk[];
  /** Passages that read like instructions to an AI (SECURITY §6.4). */
  readonly flaggedPassages: number;
  /** Hidden characters removed, and chat-template tokens defused (SECURITY §6.2). */
  readonly hiddenCharacters: number;
  readonly templateTokens: number;
  readonly truncated: boolean;
}

/** The page's own language code: "en-GB" is "en". */
function languageCode(value: string | undefined): string | null {
  const code = /^([a-z]{2})(?:[-_]|$)/i.exec(value?.trim() ?? '')?.[1];
  return code ? code.toLowerCase() : null;
}

/** A page's text made ready for a prompt: cleaned like a document's, and cut into passages. */
export function preparePage(address: string, extracted: ExtractedPage, now: number): WebPage {
  const url = canonicalUrl(address) ?? address;
  const site = siteOf(url);
  const prepared = prepareDocument(extracted.blocks);
  const title = titleWithoutSite(
    cutTo(normalizeUntrustedLine(extracted.title), MAX_TITLE_CHARS),
    site,
  );
  const description = cutTo(
    normalizeUntrustedLine(decodeHtmlEntities(extracted.description ?? '')),
    MAX_SNIPPET_CHARS,
  );
  const publishedAt = publishedDay(extracted.publishedAt, now);
  return {
    url,
    site,
    title: title === '' ? site : title,
    ...(description !== '' && { description }),
    ...(publishedAt && { publishedAt }),
    language: prepared.language ?? languageCode(extracted.language),
    passages: prepared.chunks,
    flaggedPassages: prepared.flaggedChunks,
    hiddenCharacters: prepared.hiddenCharacters,
    templateTokens: prepared.templateTokens,
    truncated: extracted.truncated,
  };
}
