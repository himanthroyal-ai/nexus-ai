'use client';

import { RefreshCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useHealth } from './health-context';
import { HEALTH_LABEL, StatusDot } from './health-indicator';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-all">{children}</dd>
    </div>
  );
}

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

export function StatusPanel() {
  const { status, data, latencyMs, error, checkedAt, recheck } = useHealth();
  const checking = status === 'checking';

  return (
    <section
      aria-labelledby="system-status-heading"
      className="rounded-2xl border border-border bg-surface-1 p-5"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="system-status-heading" className="text-base font-semibold">
          System status
        </h2>
        <Button variant="outline" size="sm" onClick={recheck} aria-busy={checking}>
          <RefreshCwIcon className={cn(checking && 'animate-spin')} aria-hidden="true" />
          Check again
        </Button>
      </div>

      <dl className="mt-3 divide-y divide-border text-sm">
        <Row label="API">
          <span className="inline-flex items-center gap-2">
            <StatusDot status={status} />
            {HEALTH_LABEL[status]}
          </span>
        </Row>
        <Row label="Response time">
          {latencyMs === null ? '—' : <span className="font-mono">{latencyMs} ms</span>}
        </Row>
        <Row label="Environment">{data?.environment ?? '—'}</Row>
        <Row label="API version">
          {data ? <span className="font-mono">{data.version}</span> : '—'}
        </Row>
        <Row label="Last checked">{checkedAt ? timeFormat.format(checkedAt) : '—'}</Row>
      </dl>

      {status === 'unreachable' && error ? (
        <p className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}
