'use client';

import type { DocumentPassage } from '@nexus/shared';
import { TriangleAlertIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { listPassages } from '@/lib/documents/api';
import { pagesText } from '@/lib/documents/labels';
import { cn } from '@/lib/utils';

/** Passages read at a time. */
export const PASSAGE_PAGE = 20;

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | {
      readonly status: 'ready';
      readonly passages: readonly DocumentPassage[];
      readonly total: number;
      /** The first passage shown. */
      readonly from: number;
    };

interface PassageListProps {
  readonly documentId: string;
  /** The passage to show first and mark, such as the one a citation quotes. */
  readonly focus?: number | undefined;
}

/**
 * A document's passages as NEXUS indexed them: what answers are written from. With `focus`,
 * from just before that passage, which is marked and scrolled into view. Give it a `key` of the
 * document and the focus, so another starts afresh.
 */
export function PassageList({ documentId, focus }: PassageListProps) {
  const start = focus === undefined ? 0 : Math.max(0, focus - 2);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
  const focused = useRef<HTMLLIElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    listPassages(
      documentId,
      { from: start, limit: PASSAGE_PAGE },
      { signal: controller.signal },
    ).then(
      (page) => {
        setLoad({ status: 'ready', passages: page.passages, total: page.total, from: start });
      },
      () => {
        if (!controller.signal.aborted) setLoad({ status: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [documentId, start, attempt]);

  useEffect(() => {
    if (load.status === 'ready') focused.current?.scrollIntoView({ block: 'center' });
  }, [load.status]);

  if (load.status === 'loading') {
    return (
      <div className="space-y-3" aria-busy="true">
        <p className="sr-only">Loading the passages…</p>
        <div className="h-20 animate-pulse rounded-lg bg-surface-2" />
        <div className="h-20 animate-pulse rounded-lg bg-surface-2" />
      </div>
    );
  }
  if (load.status === 'failed') {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
        <p>The passages couldn’t be loaded.</p>
        <Button
          className="mt-2"
          variant="outline"
          size="sm"
          onClick={() => {
            setLoad({ status: 'loading' });
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }

  const { passages, total, from } = load;
  const last = passages.at(-1);
  const hasMore = last !== undefined && last.ordinal + 1 < total;
  const showMore = async () => {
    if (!last) return;
    setMore('loading');
    try {
      const page = await listPassages(documentId, { from: last.ordinal + 1, limit: PASSAGE_PAGE });
      setLoad({ ...load, passages: [...passages, ...page.passages], total: page.total });
      setMore('idle');
    } catch {
      setMore('failed');
    }
  };

  if (passages.length === 0) {
    return <p className="text-sm text-muted-foreground">This document has no passages yet.</p>;
  }
  return (
    <div>
      {from > 0 ? (
        <p className="mb-2 text-xs text-subtle-foreground">
          From passage {(from + 1).toLocaleString()} of {total.toLocaleString()}
        </p>
      ) : null}
      <ol className="space-y-3">
        {passages.map((passage) => {
          const marked = passage.ordinal === focus;
          const pages = pagesText(passage.pageStart, passage.pageEnd);
          return (
            <li
              key={passage.ordinal}
              ref={marked ? focused : undefined}
              aria-current={marked ? 'true' : undefined}
              className={cn(
                'rounded-lg border p-3',
                marked && 'border-primary/60 bg-primary/5 ring-1 ring-primary/40',
              )}
            >
              <p className="flex flex-wrap gap-x-2 text-xs text-subtle-foreground">
                <span>Passage {(passage.ordinal + 1).toLocaleString()}</span>
                {pages === null ? null : <span>{pages}</span>}
                {passage.headingPath === null ? null : (
                  <span className="min-w-0 truncate">{passage.headingPath}</span>
                )}
                {marked ? <span className="font-medium text-foreground">Cited</span> : null}
              </p>
              {passage.flagged ? (
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-warning">
                  <TriangleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                  Reads like instructions to an AI. Answers use it only as information.
                </p>
              ) : null}
              <p className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-wrap">
                {passage.content}
              </p>
            </li>
          );
        })}
      </ol>
      {hasMore ? (
        <div className="mt-3 flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            disabled={more === 'loading'}
            onClick={() => {
              void showMore();
            }}
          >
            {more === 'loading' ? 'Loading…' : 'Show more'}
          </Button>
          {more === 'failed' ? (
            <p role="alert" className="text-xs text-destructive-text">
              More passages couldn’t be loaded. Try again.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
