'use client';

import type { Citation } from '@nexus/shared';
import { Component, memo, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { remarkCitations } from '@/lib/chat/citations';
import { CopyButton } from './copy-button';
import { CitationMark, CitationsProvider, type OpenSource } from './sources';

/** The parts of a syntax-tree node this file reads. */
interface TreeNode {
  readonly type: string;
  readonly value?: string;
  readonly tagName?: string;
  readonly properties?: { readonly className?: unknown; readonly dataCitation?: unknown };
  readonly children?: readonly TreeNode[];
}

/** The text inside a node: what a code block's copy button copies. */
function textOf(node: TreeNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

/** `language-ts` → "ts". */
function languageOf(node: TreeNode | undefined): string | undefined {
  const code = node?.children?.find((child) => child.tagName === 'code');
  const classes = code?.properties?.className;
  if (!Array.isArray(classes)) return undefined;
  for (const name of classes) {
    if (typeof name === 'string' && name.startsWith('language-')) return name.slice(9);
  }
  return undefined;
}

const COMPONENTS: Components = {
  // Links open in a new tab and tell the target nothing about this page. A link whose target
  // the URL filter removed (`javascript:` and the like) is shown as plain text.
  a({ href, title, children }) {
    if (typeof href !== 'string' || href === '') return <span>{children}</span>;
    return (
      <a href={href} title={title} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    );
  },
  // Pictures in an answer are never loaded: an image URL in model output could report what
  // you are reading to someone else's server. A link lets you open it yourself.
  img({ src, alt }) {
    const label = alt ? `Image: ${alt}` : 'Image';
    if (typeof src !== 'string' || src === '') return <span>{label}</span>;
    return (
      <a href={src} target="_blank" rel="noopener noreferrer nofollow">
        {label}
      </a>
    );
  },
  pre({ node, children }) {
    const tree: TreeNode | undefined = node;
    const language = languageOf(tree);
    return (
      <div className="code-block">
        <div className="code-block-header">
          <span>{language ?? 'code'}</span>
          <CopyButton text={() => textOf(tree).replace(/\n$/, '')} label="Copy code" />
        </div>
        {/* Focusable, so a keyboard can scroll a long line into view. */}
        <pre tabIndex={0}>{children}</pre>
      </div>
    );
  },
  // A citation mark (see remarkCitations); any other <sup> stays one.
  sup({ node, children }) {
    const tree: TreeNode | undefined = node;
    const n = Number(tree?.properties?.dataCitation);
    return Number.isInteger(n) && n > 0 ? <CitationMark n={n} /> : <sup>{children}</sup>;
  },
  table({ children }) {
    return (
      <div className="table-wrap" tabIndex={0}>
        <table>{children}</table>
      </div>
    );
  },
};

const REMARK_PLUGINS: Options['remarkPlugins'] = [remarkGfm];
const NO_CITATIONS: readonly Citation[] = [];
// Only code blocks that name their language are highlighted; `detect` stays off.
const HIGHLIGHT: Options['rehypePlugins'] = [
  [rehypeHighlight, { plainText: ['txt', 'text', 'plaintext'] }],
];
const NONE: Options['rehypePlugins'] = [];

interface MarkdownProps {
  readonly text: string;
  /**
   * The answer is still being written: a dot marks where text is arriving, and code is not
   * highlighted yet (highlighting reruns on every change).
   */
  readonly streaming?: boolean;
  /** The answer's citations: its `[n]` marks become chips that preview their sources. */
  readonly citations?: readonly Citation[];
  /** Opens a cited document; keep it the same function between renders. */
  readonly onOpenSource?: OpenSource | undefined;
}

/**
 * An answer's Markdown (GitHub flavour) as React elements. Raw HTML in it is shown as text,
 * never parsed, and link targets pass react-markdown's URL filter, so an answer can't run
 * script in this page.
 */
export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  citations = NO_CITATIONS,
  onOpenSource,
}: MarkdownProps) {
  const cited = useMemo(() => {
    const byNumber = new Map(citations.map((citation) => [citation.n, citation]));
    const plugins: Options['remarkPlugins'] =
      byNumber.size === 0
        ? REMARK_PLUGINS
        : [remarkGfm, [remarkCitations, { numbers: new Set(byNumber.keys()) }]];
    return { byNumber, plugins };
  }, [citations]);
  const context = useMemo(
    () => ({ byNumber: cited.byNumber, onOpen: onOpenSource }),
    [cited.byNumber, onOpenSource],
  );
  return (
    <MarkdownBoundary text={text} fallback={<p className="whitespace-pre-wrap">{text}</p>}>
      <CitationsProvider value={context}>
        <div className="markdown" data-streaming={streaming ? '' : undefined}>
          <ReactMarkdown
            remarkPlugins={cited.plugins}
            rehypePlugins={streaming ? NONE : HIGHLIGHT}
            components={COMPONENTS}
          >
            {text}
          </ReactMarkdown>
        </div>
      </CitationsProvider>
    </MarkdownBoundary>
  );
});

interface BoundaryProps {
  /** The text being shown: when it changes, rendering is tried again. */
  readonly text: string;
  readonly fallback: ReactNode;
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly text: string;
  readonly failed: boolean;
}

/** If rendering ever fails on some text, show it plain rather than lose the answer. */
class MarkdownBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { text: this.props.text, failed: false };

  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.text === state.text ? null : { text: props.text, failed: false };
  }

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
