'use client';

import type { HealthStatus } from '@/hooks/use-health-check';
import { cn } from '@/lib/utils';
import { useHealth } from './health-context';

export const HEALTH_LABEL: Record<HealthStatus, string> = {
  checking: 'Checking…',
  operational: 'Operational',
  unreachable: 'Unreachable',
};

export function StatusDot({ status, className }: { status: HealthStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative inline-flex size-2 shrink-0 rounded-full',
        status === 'operational' && 'bg-success',
        status === 'unreachable' && 'bg-destructive',
        status === 'checking' && 'animate-pulse bg-subtle-foreground',
        className,
      )}
    />
  );
}

/** Compact live status for the top bar. The only live region for health changes. */
export function HealthIndicator() {
  const { status } = useHealth();
  return (
    <div
      role="status"
      className="flex h-8 items-center gap-2 rounded-full border border-border px-3 text-xs text-muted-foreground"
    >
      <StatusDot status={status} />
      <span className="sr-only sm:not-sr-only">API</span>
      <span className="font-medium text-foreground">{HEALTH_LABEL[status]}</span>
    </div>
  );
}
