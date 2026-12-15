'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { failureDetail, traceIdOf } from '@/lib/failure';
import { useOnline } from '@/lib/online';
import { cn } from '@/lib/utils';

/*
 * The states every screen designs (UI_DESIGN): loading as a skeleton, empty, and an error with
 * what to do, the trace id and Try again. Shared, so they look and read the same everywhere.
 */

/** A placeholder block, shaped like what is loading. */
export function Skeleton({ className }: { readonly className?: string }) {
  return <div className={cn('animate-pulse rounded-xl bg-surface-2', className)} />;
}

/** Skeletons, with what is loading said to screen readers. */
export function LoadingState({
  label,
  children,
  className,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div aria-busy="true" className={className}>
      <p className="sr-only">{label}</p>
      {children}
    </div>
  );
}

/** Nothing here yet, and how to add something. */
export function EmptyState({
  title,
  children,
  className,
}: {
  readonly title: string;
  readonly children?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn('rounded-xl border border-dashed p-6 text-center', className)}>
      <p className="text-sm font-medium">{title}</p>
      {children === undefined ? null : (
        <div className="mt-1 text-sm text-muted-foreground">{children}</div>
      )}
    </div>
  );
}

/** The server's trace id, easy to select and copy into a report. */
export function TraceId({ id, className }: { readonly id: string; readonly className?: string }) {
  return (
    <p className={cn('font-mono text-[11px] text-subtle-foreground', className)}>
      Trace ID: <span className="select-all">{id}</span>
    </p>
  );
}

/**
 * Something failed to load: what, why when it is known (offline, a usage limit, too slow), the
 * trace id, and Try again.
 */
export function ErrorState({
  title,
  error,
  onRetry,
  retryLabel = 'Try again',
  className,
}: {
  readonly title: string;
  readonly error?: unknown;
  readonly onRetry?: () => void;
  readonly retryLabel?: string;
  readonly className?: string;
}) {
  const online = useOnline();
  const detail = failureDetail(error, online);
  const traceId = traceIdOf(error);
  return (
    <div
      className={cn(
        'rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm',
        className,
      )}
    >
      <div role="alert">
        <p className="font-medium">{title}</p>
        {detail === null ? null : <p className="mt-1 text-muted-foreground">{detail}</p>}
      </div>
      {traceId === null ? null : <TraceId id={traceId} className="mt-1" />}
      {onRetry === undefined ? null : (
        <Button variant="outline" className="mt-3" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
