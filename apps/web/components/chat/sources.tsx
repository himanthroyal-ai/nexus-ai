'use client';

import type { Check, Citation } from '@nexus/shared';
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleXIcon,
  FileTextIcon,
  GlobeIcon,
  InfoIcon,
  LanguagesIcon,
  type LucideIcon,
} from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { deletedSource, sourceName, verifiedText, webSite } from '@/lib/chat/citations';
import { cn } from '@/lib/utils';

/** Opens a cited document at the passage (the document viewer). */
export type OpenSource = (citation: Citation) => void;

interface CitationsValue {
  readonly byNumber: ReadonlyMap<number, Citation>;
  readonly onOpen: OpenSource | undefined;
}

const CitationsContext = createContext<CitationsValue>({ byNumber: new Map(), onOpen: undefined });

/** The answer's citations, for the `[n]` marks its Markdown draws. */
export function CitationsProvider({
  value,
  children,
}: {
  readonly value: CitationsValue;
  readonly children: ReactNode;
}) {
  return <CitationsContext.Provider value={value}>{children}</CitationsContext.Provider>;
}

/** A `[n]` mark in an answer: a chip that previews its source. */
export function CitationMark({ n }: { readonly n: number }) {
  const { byNumber, onOpen } = useContext(CitationsContext);
  const citation = byNumber.get(n);
  if (!citation) return <sup>{n}</sup>;
  return (
    <SourcePreview citation={citation} onOpen={onOpen}>
      <button
        type="button"
        aria-label={`Source ${String(n)}: ${sourceName(citation)}`}
        className={cn(
          'mx-0.5 inline-flex h-[1.15rem] min-w-[1.15rem] -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[11px] leading-none font-semibold tabular-nums transition-colors focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50',
          deletedSource(citation)
            ? 'bg-surface-3 text-subtle-foreground line-through'
            : 'bg-primary/15 text-accent-text hover:bg-primary/25',
        )}
      >
        {n}
      </button>
    </SourcePreview>
  );
}

const CHECK_ICON: Record<Check['status'], { icon: LucideIcon; className: string }> = {
  pass: { icon: CircleCheckIcon, className: 'text-success' },
  warn: { icon: CircleAlertIcon, className: 'text-warning' },
  fail: { icon: CircleXIcon, className: 'text-destructive' },
  info: { icon: InfoIcon, className: 'text-subtle-foreground' },
};

/**
 * Under an answer from documents (UI_DESIGN §5): a chip for each source it cites, and what the
 * server checked — how many passages it read, and whether the citations match them.
 */
export function SourceList({
  citations,
  checks,
  onOpen,
}: {
  readonly citations: readonly Citation[];
  readonly checks: readonly Check[];
  readonly onOpen?: OpenSource | undefined;
}) {
  if (citations.length === 0 && checks.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5">
      {citations.length > 0 ? (
        <ul aria-label="Sources" className="flex flex-wrap gap-1.5">
          {citations.map((citation) => (
            <li key={citation.n} className="min-w-0">
              <SourcePreview citation={citation} onOpen={onOpen}>
                <button
                  type="button"
                  aria-label={`Source ${String(citation.n)}: ${sourceName(citation)}`}
                  className={cn(
                    'flex h-7 max-w-64 items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 text-xs transition-colors hover:bg-surface-3 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50',
                    deletedSource(citation) && 'text-subtle-foreground',
                  )}
                >
                  {/* The space keeps the shown text inside the name (WCAG 2.5.3), unseen. */}
                  <span className="font-semibold text-accent-text tabular-nums">{citation.n} </span>
                  <span className={cn('truncate', deletedSource(citation) && 'italic')}>
                    {sourceName(citation)}
                  </span>
                </button>
              </SourcePreview>
            </li>
          ))}
        </ul>
      ) : null}
      {checks.length > 0 ? (
        <ul aria-label="Checks" className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {checks.map((check) => {
            const { icon: Icon, className } = CHECK_ICON[check.status];
            return (
              <li key={check.id} className="flex items-center gap-1 text-muted-foreground">
                <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
                {check.label}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = 150;

/**
 * A source's card: opens on click or Enter, and also while a mouse rests on the chip, so the
 * passage can be read without clicking (UI_DESIGN §5, citation hover card).
 */
function SourcePreview({
  citation,
  onOpen,
  children,
}: {
  readonly citation: Citation;
  readonly onOpen: OpenSource | undefined;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const later = (next: boolean, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setOpen(next);
    }, ms);
  };
  const hover = {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') later(true, OPEN_DELAY_MS);
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') later(false, CLOSE_DELAY_MS);
    },
  };
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        window.clearTimeout(timer.current);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild {...hover}>
        {children}
      </PopoverTrigger>
      <PopoverContent
        className="w-80 bg-surface-2/72 inset-shadow-[0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-lg"
        // Reading the card must not move focus away from the answer.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
        }}
        {...hover}
      >
        <SourceCard
          citation={citation}
          onOpen={
            onOpen
              ? () => {
                  setOpen(false);
                  onOpen(citation);
                }
              : undefined
          }
        />
      </PopoverContent>
    </Popover>
  );
}

function SourceCard({
  citation,
  onOpen,
}: {
  readonly citation: Citation;
  readonly onOpen: (() => void) | undefined;
}) {
  if (deletedSource(citation)) {
    return (
      <div className="text-sm">
        <h3 className="font-medium">Source {citation.n}: a deleted document</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          The document was deleted, so its words are no longer kept and this source can’t be shown.
        </p>
      </div>
    );
  }
  const verified = verifiedText(citation);
  const site = webSite(citation);
  const Icon = citation.sourceType === 'web' ? GlobeIcon : FileTextIcon;
  return (
    <div className="text-sm">
      <div className="flex items-start gap-2">
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent-text" />
        <div className="min-w-0 flex-1">
          <h3 className="font-medium break-words">
            <span className="sr-only">Source {citation.n}: </span>
            {citation.title === '' ? site : citation.title}
          </h3>
          {site === '' ? null : <p className="text-xs text-muted-foreground">{site}</p>}
        </div>
        {citation.page === undefined ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">Page {citation.page}</span>
        )}
      </div>
      {citation.snippet === '' ? null : (
        <blockquote className="mt-2 line-clamp-6 border-l-2 border-primary/50 pl-2.5 text-[13px] leading-snug text-muted-foreground">
          {citation.snippet}
        </blockquote>
      )}
      {verified === null ? null : (
        <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
          {citation.verified === null ? (
            <LanguagesIcon aria-hidden="true" className="size-3.5" />
          ) : citation.verified ? (
            <CircleCheckIcon aria-hidden="true" className="size-3.5 text-success" />
          ) : (
            <CircleAlertIcon aria-hidden="true" className="size-3.5 text-warning" />
          )}
          {verified}
        </p>
      )}
      {citation.url ? (
        <a
          href={citation.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="mt-2 block truncate text-xs text-accent-text underline-offset-2 hover:underline"
        >
          {citation.url}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : null}
      {onOpen && citation.documentId !== undefined ? (
        <Button variant="outline" size="sm" className="mt-3" onClick={onOpen}>
          Open in the document
        </Button>
      ) : null}
    </div>
  );
}
