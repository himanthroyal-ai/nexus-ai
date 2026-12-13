'use client';

import { ChevronLeftIcon, ChevronRightIcon, LoaderCircleIcon } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import { Button } from '@/components/ui/button';
import { documentFile } from '@/lib/documents/file-cache';
import { openPdf } from '@/lib/documents/pdf-view';

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly pdf: PDFDocumentProxy };

interface PdfPagesProps {
  readonly documentId: string;
  readonly title: string;
  /** The page to open at, from 1. */
  readonly page: number;
}

/**
 * A PDF's pages, one at a time, drawn by pdf.js: the file is downloaded once and kept in this
 * browser (lib/documents/file-cache.ts). Give it a `key` of the document, so another starts
 * afresh.
 */
export function PdfPages({ documentId, title, page: startPage }: PdfPagesProps) {
  const { state: auth } = useAuth();
  const userId = auth.status === 'signed_in' ? auth.user.id : null;
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(startPage);
  const [drawing, setDrawing] = useState<'drawing' | 'done' | 'failed'>('drawing');
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (userId === null) return;
    const controller = new AbortController();
    let opened: PDFDocumentProxy | null = null;
    documentFile(userId, documentId, controller.signal)
      .then(openPdf)
      .then(
        (pdf) => {
          if (controller.signal.aborted) {
            void pdf.loadingTask.destroy();
            return;
          }
          opened = pdf;
          setLoad({ status: 'ready', pdf });
        },
        () => {
          if (!controller.signal.aborted) setLoad({ status: 'failed' });
        },
      );
    return () => {
      controller.abort();
      void opened?.loadingTask.destroy();
    };
  }, [userId, documentId, attempt]);

  const pdf = load.status === 'ready' ? load.pdf : null;
  const total = pdf?.numPages ?? 0;
  const shown = total === 0 ? page : Math.min(Math.max(1, page), total);

  // Draw the page shown, sharp on high-density screens; a newer page cancels an older one.
  useEffect(() => {
    const target = canvas.current;
    if (!pdf || !target) return;
    let stopped = false;
    let task: RenderTask | null = null;
    pdf
      .getPage(shown)
      .then((pdfPage) => {
        if (stopped) return;
        const width = target.parentElement?.clientWidth ?? 600;
        const scale = (width / pdfPage.getViewport({ scale: 1 }).width) * devicePixelRatio;
        const viewport = pdfPage.getViewport({ scale });
        target.width = Math.floor(viewport.width);
        target.height = Math.floor(viewport.height);
        task = pdfPage.render({ canvas: target, viewport });
        return task.promise;
      })
      .then(
        () => {
          if (!stopped) setDrawing('done');
        },
        () => {
          if (!stopped) setDrawing('failed');
        },
      );
    return () => {
      stopped = true;
      task?.cancel();
    };
  }, [pdf, shown]);

  const go = (next: number) => {
    setDrawing('drawing');
    setPage(next);
  };

  if (load.status === 'failed') {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
        <p>The file couldn’t be opened. Its passages are under “Passages”.</p>
        <Button
          className="mt-3"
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

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Previous page"
          disabled={!pdf || shown <= 1}
          onClick={() => {
            go(shown - 1);
          }}
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
        <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
          {pdf ? `Page ${shown.toLocaleString()} of ${total.toLocaleString()}` : 'Opening…'}
        </p>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Next page"
          disabled={!pdf || shown >= total}
          onClick={() => {
            go(shown + 1);
          }}
        >
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="relative min-h-40 overflow-hidden rounded-lg border bg-white">
        <canvas
          ref={canvas}
          role="img"
          aria-label={`Page ${shown.toLocaleString()} of ${title}`}
          className="block h-auto w-full"
        />
        {!pdf || drawing === 'drawing' ? (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-2/60">
            <LoaderCircleIcon
              aria-hidden="true"
              className="size-5 animate-spin text-muted-foreground"
            />
            <span className="sr-only">Drawing the page…</span>
          </div>
        ) : null}
        {drawing === 'failed' ? (
          <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 px-4 text-center text-sm text-neutral-700">
            This page couldn’t be drawn.
          </p>
        ) : null}
      </div>
    </div>
  );
}
