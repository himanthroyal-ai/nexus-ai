'use client';

import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** ‹ 2/3 ›: moves between versions of a message (edits) or of an answer (regenerations). */
export function BranchNav({
  index,
  count,
  noun,
  disabled = false,
  onSelect,
}: {
  readonly index: number;
  readonly count: number;
  /** What the versions are, for screen readers: "message" or "answer". */
  readonly noun: string;
  readonly disabled?: boolean;
  readonly onSelect: (index: number) => void;
}) {
  if (count < 2) return null;
  return (
    <div
      role="group"
      aria-label={`${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${String(index + 1)} of ${String(count)}`}
      className="flex items-center text-xs text-subtle-foreground"
    >
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Previous ${noun}`}
        disabled={disabled || index === 0}
        onClick={() => {
          onSelect(index - 1);
        }}
      >
        <ChevronLeftIcon aria-hidden="true" />
      </Button>
      <span aria-hidden="true" className="min-w-7 text-center tabular-nums">
        {index + 1}/{count}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Next ${noun}`}
        disabled={disabled || index === count - 1}
        onClick={() => {
          onSelect(index + 1);
        }}
      >
        <ChevronRightIcon aria-hidden="true" />
      </Button>
    </div>
  );
}
