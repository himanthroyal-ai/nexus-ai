'use client';

import type { Citation } from '@nexus/shared';
import { useState } from 'react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { PassageList } from './passage-list';
import { PdfPages } from './pdf-pages';

/** A document to look at, and where. */
export interface ViewerTarget {
  readonly documentId: string;
  readonly title: string;
  /** Under the title: what the document is, or which source it is. */
  readonly description: string;
  /** A PDF: its pages can be shown as drawn. */
  readonly pdf: boolean;
  /** The page to open at, from 1. */
  readonly page?: number | undefined;
  /** The passage to mark, from 0. */
  readonly passage?: number | undefined;
}

/** Where a citation points: its passage, and its page in a PDF (only PDFs have pages). */
export function citationTarget(citation: Citation): ViewerTarget | null {
  if (citation.documentId === undefined) return null;
  const page = citation.page === undefined ? '' : `, page ${String(citation.page)}`;
  return {
    documentId: citation.documentId,
    title: citation.title,
    description: `Source ${String(citation.n)}${page}.`,
    pdf: citation.page !== undefined,
    page: citation.page,
    passage: citation.passage,
  };
}

interface DocumentViewerProps {
  /** null: closed. */
  readonly target: ViewerTarget | null;
  readonly onClose: () => void;
}

/**
 * A document in a side sheet: a PDF's pages as drawn, opened at the page asked for, and for
 * every document its passages as NEXUS indexed them, with the one asked for marked.
 */
export function DocumentViewer({ target, onClose }: DocumentViewerProps) {
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full gap-0 sm:max-w-xl">
        {target ? (
          // A fresh view for each document and place.
          <ViewerBody
            key={`${target.documentId}:${String(target.page)}:${String(target.passage)}`}
            target={target}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ViewerBody({ target }: { readonly target: ViewerTarget }) {
  const [view, setView] = useState<'page' | 'passages'>(target.pdf ? 'page' : 'passages');
  return (
    <>
      <SheetHeader className="border-b pr-12">
        <SheetTitle className="truncate">{target.title}</SheetTitle>
        <SheetDescription>
          {target.description}
          {target.passage !== undefined && view === 'passages'
            ? ' The passage the answer cites is marked.'
            : ''}
        </SheetDescription>
        {target.pdf ? (
          <div role="group" aria-label="Show" className="mt-2 flex gap-1">
            {(['page', 'passages'] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                className={cn(
                  'rounded-full px-3 py-1 text-xs font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50',
                  view === option
                    ? 'bg-primary/15 text-accent-text'
                    : 'text-muted-foreground hover:bg-surface-3',
                )}
                onClick={() => {
                  setView(option);
                }}
              >
                {option === 'page' ? 'Pages' : 'Passages'}
              </button>
            ))}
          </div>
        ) : null}
      </SheetHeader>
      {/* Focusable, so the keyboard can scroll it too. */}
      <div
        role="region"
        aria-label={view === 'page' ? 'Pages' : 'Passages'}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-y-auto p-4 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset dark:focus-visible:ring-ring/50"
      >
        {view === 'page' ? (
          <PdfPages documentId={target.documentId} title={target.title} page={target.page ?? 1} />
        ) : (
          <PassageList documentId={target.documentId} focus={target.passage} />
        )}
      </div>
    </>
  );
}
