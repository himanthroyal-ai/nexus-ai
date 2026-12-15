'use client';

import type { Feedback, FeedbackReason, FeedbackRequest } from '@nexus/shared';
import { ThumbsDownIcon, ThumbsUpIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

const REASONS: readonly { reason: FeedbackReason; label: string }[] = [
  { reason: 'incorrect', label: 'Incorrect' },
  { reason: 'unhelpful', label: 'Not helpful' },
  { reason: 'unsafe', label: 'Unsafe or harmful' },
  { reason: 'other', label: 'Something else' },
];

/** 👍 / 👎 with a reason. Clicking the current rating again removes it. */
export function FeedbackButtons({
  feedback,
  onRate,
}: {
  readonly feedback: Feedback | null;
  /** null removes the rating. */
  readonly onRate: (request: FeedbackRequest | null) => void;
}) {
  const up = feedback?.rating === 'up';
  const down = feedback?.rating === 'down';
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Good answer"
        aria-pressed={up}
        className={cn(up && 'text-accent-text')}
        onClick={() => {
          onRate(up ? null : { rating: 'up' });
        }}
      >
        <ThumbsUpIcon aria-hidden="true" className={cn(up && 'fill-current')} />
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={down ? 'Bad answer (rated)' : 'Bad answer'}
            className={cn(down && 'text-accent-text')}
          >
            <ThumbsDownIcon aria-hidden="true" className={cn(down && 'fill-current')} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>What was wrong?</DropdownMenuLabel>
          {REASONS.map(({ reason, label }) => (
            <DropdownMenuItem
              key={reason}
              onSelect={() => {
                onRate({ rating: 'down', reason });
              }}
            >
              {label}
              {feedback?.reason === reason ? <span className="sr-only"> (selected)</span> : null}
            </DropdownMenuItem>
          ))}
          {down ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  onRate(null);
                }}
              >
                Remove rating
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
