'use client';

import { usageView } from '@/lib/usage';
import { cn } from '@/lib/utils';
import { useUsage } from './usage-context';

/**
 * Today's answers against the daily cap, at the bottom of the sidebar: the real cap, which is
 * lower while the free models run low, and when the count starts again. No upsell: there is
 * nothing to buy.
 */
export function UsageMeter() {
  const { usage, checkedAt, failed } = useUsage();
  const view = usage && checkedAt ? usageView(usage, checkedAt) : null;

  return (
    <div className="px-4 py-3 text-xs">
      <p className="flex items-baseline justify-between gap-2">
        <span className="font-medium text-muted-foreground">Messages today</span>
        <span className="text-foreground tabular-nums">
          {view ? view.count : failed ? '—' : '…'}
        </span>
      </p>
      <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-200 ease-out',
            view?.reached ? 'bg-warning' : 'bg-primary',
          )}
          style={{ width: `${String(Math.round((view?.fraction ?? 0) * 100))}%` }}
        />
      </div>
      {view ? (
        <>
          <p className={cn('mt-2', view.reached ? 'text-foreground' : 'text-subtle-foreground')}>
            {view.reset}
          </p>
          {view.lowered === null ? null : (
            <p className="mt-1 text-subtle-foreground">{view.lowered}</p>
          )}
        </>
      ) : failed ? (
        <p className="mt-2 text-subtle-foreground">Today’s count couldn’t be loaded.</p>
      ) : null}
    </div>
  );
}
