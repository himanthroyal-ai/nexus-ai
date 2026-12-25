/** The parts of a Markdown syntax-tree (mdast) node this file reads and writes. */
interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

/** `<br>`, `<br/>` or `<br />`, alone: the one tag models write in table cells. */
const LINE_BREAK = /^<br\s*\/?>$/iu;

function replaceBreaks(node: MarkdownNode): void {
  if (!node.children) return;
  node.children = node.children.map((child) =>
    child.type === 'html' && LINE_BREAK.test(child.value?.trim() ?? '') ? { type: 'break' } : child,
  );
  for (const child of node.children) replaceBreaks(child);
}

/**
 * A remark plugin: a `<br>` in an answer becomes a line break, as the model meant it. Models
 * put them in table cells, where Markdown has no other way to break a line, and the page showed
 * the tag as text (review of 25 Dec 2026). Any other HTML is still shown as text, never parsed.
 */
export function remarkLineBreaks() {
  return (tree: MarkdownNode) => {
    replaceBreaks(tree);
  };
}
