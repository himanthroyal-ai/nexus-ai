import type { Citation } from '@nexus/shared';

/** The parts of a Markdown syntax-tree (mdast) node this file reads and writes. */
interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: Record<string, unknown>;
}

/** Where a mark is never a citation: inside links and code. */
const SKIP = new Set(['link', 'linkReference', 'inlineCode', 'code', 'definition', 'html']);

const MARK = /\[(\d{1,3})\]/g;

/**
 * A citation mark as the HTML tree sees it: `<sup data-citation="n">n</sup>`, which the answer's
 * Markdown components draw as a source chip.
 */
function markNode(n: number): MarkdownNode {
  return {
    type: 'citationMark',
    children: [],
    data: {
      hName: 'sup',
      hProperties: { dataCitation: String(n) },
      hChildren: [{ type: 'text', value: String(n) }],
    },
  };
}

/** One text with its `[n]` marks cut out, for the citations the answer has. */
function splitText(value: string, numbers: ReadonlySet<number>): MarkdownNode[] {
  const parts: MarkdownNode[] = [];
  let from = 0;
  for (const match of value.matchAll(MARK)) {
    const n = Number(match[1]);
    if (!numbers.has(n)) continue;
    if (match.index > from) parts.push({ type: 'text', value: value.slice(from, match.index) });
    parts.push(markNode(n));
    from = match.index + match[0].length;
  }
  if (from === 0) return [{ type: 'text', value }];
  if (from < value.length) parts.push({ type: 'text', value: value.slice(from) });
  return parts;
}

function markCitations(node: MarkdownNode, numbers: ReadonlySet<number>): void {
  if (!node.children || SKIP.has(node.type)) return;
  const children: MarkdownNode[] = [];
  let text: string | null = null;
  const flush = () => {
    if (text !== null) children.push(...splitText(text, numbers));
    text = null;
  };
  for (const child of node.children) {
    // A mark can fall across two text nodes ("[", "1]"): they are read as one.
    if (child.type === 'text' && child.value !== undefined) {
      text = (text ?? '') + child.value;
      continue;
    }
    flush();
    markCitations(child, numbers);
    children.push(child);
  }
  flush();
  node.children = children;
}

/**
 * A remark plugin: the answer's `[n]` marks that name one of its citations become citation
 * nodes. Other bracketed numbers, and any inside code or links, stay as they are.
 */
export function remarkCitations(options: { readonly numbers: ReadonlySet<number> }) {
  return (tree: MarkdownNode) => {
    if (options.numbers.size > 0) markCitations(tree, options.numbers);
  };
}

/** "handbook, page 3", a web page's title — or what is left of a source whose document was deleted. */
export function sourceName(citation: Citation): string {
  if (deletedSource(citation)) return 'A deleted document';
  if (citation.sourceType === 'web')
    return citation.title === '' ? webSite(citation) : citation.title;
  return citation.page === undefined
    ? citation.title
    : `${citation.title}, page ${String(citation.page)}`;
}

/** A web page's site, as people name it: "en.wikipedia.org". Empty for other sources. */
export function webSite(citation: Citation): string {
  if (citation.url === undefined) return '';
  try {
    return new URL(citation.url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The document a citation came from was deleted: its title and words went with it. */
export function deletedSource(citation: Citation): boolean {
  return citation.sourceType === 'chunk' && citation.documentId === undefined;
}

/**
 * What the server found when it checked the cited passage: for a web page, against what was
 * read of it (the search's quote, and the parts read). A source in another language than the
 * answer isn't checked: its words can't be compared.
 */
export function verifiedText(citation: Citation): string | null {
  if (citation.verified === undefined) return null;
  if (citation.verified === null) {
    return citation.sourceType === 'web'
      ? 'Not checked: the page is in another language'
      : 'Not checked: the passage is in another language';
  }
  if (citation.sourceType === 'web') {
    return citation.verified
      ? 'Checked against what was read of the page'
      : 'Couldn’t be confirmed in what was read of the page';
  }
  return citation.verified ? 'Checked against the passage' : 'Couldn’t be confirmed in the passage';
}
