'use client';

import type { AnswerRun, RunStep } from '@nexus/shared';
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CirclePauseIcon,
  CircleSlashIcon,
  CircleXIcon,
  ClockAlertIcon,
  HandIcon,
  LoaderCircleIcon,
  type LucideIcon,
} from 'lucide-react';
import { formatDuration } from '@/lib/chat/labels';
import {
  onlyDenied,
  shown,
  STEP_STATUS_TEXT,
  stepJson,
  stepsGoneWrong,
  stepTitle,
  timelineLine,
} from '@/lib/chat/steps';
import { cn } from '@/lib/utils';

const SPIN = 'text-accent-text motion-safe:animate-spin';

const STEP_ICONS: Readonly<
  Record<RunStep['status'], { readonly icon: LucideIcon; readonly className: string }>
> = {
  running: { icon: LoaderCircleIcon, className: SPIN },
  awaiting_approval: { icon: HandIcon, className: 'text-warning' },
  succeeded: { icon: CircleCheckIcon, className: 'text-success' },
  failed: { icon: CircleXIcon, className: 'text-destructive' },
  denied: { icon: CircleSlashIcon, className: 'text-subtle-foreground' },
  timeout: { icon: ClockAlertIcon, className: 'text-warning' },
  cancelled: { icon: CircleMinusIcon, className: 'text-subtle-foreground' },
};

/** The icon for the task as a whole: what it is doing, or how it went. */
function runIcon(run: AnswerRun): { readonly icon: LucideIcon; readonly className: string } {
  switch (run.status) {
    case 'planning':
    case 'running':
      return { icon: LoaderCircleIcon, className: SPIN };
    case 'awaiting_approval':
      return { icon: HandIcon, className: 'text-warning' };
    case 'paused':
      return { icon: CirclePauseIcon, className: 'text-subtle-foreground' };
    case 'cancelled':
      return { icon: CircleMinusIcon, className: 'text-subtle-foreground' };
    default:
      if (stepsGoneWrong(run.steps) > 0 || run.status === 'failed') {
        return { icon: CircleAlertIcon, className: 'text-warning' };
      }
      return onlyDenied(run.steps)
        ? { icon: CircleSlashIcon, className: 'text-subtle-foreground' }
        : { icon: CircleCheckIcon, className: 'text-success' };
  }
}

/**
 * The agent timeline (UI_DESIGN §5): a line saying what the answer's task did, or is doing,
 * that opens to its steps. Each step opens in turn to what it was given and what it gave back.
 * Nothing shows for a task with no steps.
 */
export function AgentTimeline({
  run: saved,
  streaming = false,
}: {
  readonly run: AnswerRun;
  /** The answer is being written here: a task paused between its requests carries on now. */
  readonly streaming?: boolean | undefined;
}) {
  const run: AnswerRun =
    streaming && saved.status === 'paused' ? { ...saved, status: 'running' } : saved;
  if (run.steps.length === 0) return null;
  const { icon: Icon, className } = runIcon(run);
  const wrong = stepsGoneWrong(run.steps);
  const count = run.steps.length;
  return (
    <details className="group/timeline mb-2">
      <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-md py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform group-open/timeline:rotate-90"
        />
        <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', className)} />
        <span className="min-w-0 truncate">{timelineLine(run)}</span>
        {wrong > 0 ? (
          <span className="shrink-0 text-warning">
            · {wrong === 1 ? '1 step went wrong' : `${String(wrong)} steps went wrong`}
          </span>
        ) : null}
        <span className="sr-only">{`. ${count === 1 ? '1 step' : `${String(count)} steps`}`}</span>
      </summary>
      <ol className="mt-2 mb-3 ml-1.5 space-y-2 border-l border-border pl-3">
        {run.steps.map((step) => (
          <StepItem key={step.step} step={step} />
        ))}
      </ol>
    </details>
  );
}

function StepItem({ step }: { readonly step: RunStep }) {
  const { icon: Icon, className } = STEP_ICONS[step.status];
  const head = (
    <span className="flex items-start gap-2">
      <Icon aria-hidden="true" className={cn('mt-px size-3.5 shrink-0', className)} />
      <span className="min-w-0 flex-1 break-words">
        <span className="font-medium text-foreground">{stepTitle(step)}</span>
        <span className="sr-only">{`, ${STEP_STATUS_TEXT[step.status]}`}</span>
        {step.summary === undefined ? null : (
          <span className="text-muted-foreground"> · {step.summary}</span>
        )}
      </span>
      {/* A step quicker than a millisecond shows no time. */}
      {step.latencyMs === undefined || step.latencyMs < 1 ? null : (
        <span className="shrink-0 text-subtle-foreground tabular-nums">
          <span className="sr-only">took </span>
          {formatDuration(step.latencyMs)}
        </span>
      )}
    </span>
  );
  const detailed = shown(step.input) || shown(step.output) || step.error !== undefined;
  return (
    <li className="text-xs leading-snug">
      {detailed ? (
        <details>
          <summary className="cursor-pointer list-none rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            {head}
          </summary>
          <div className="mt-1.5 space-y-2 pl-5.5">
            {step.error === undefined ? null : (
              <p className="text-destructive-text">{step.error}</p>
            )}
            {shown(step.input) ? <Payload label="Input" value={step.input} /> : null}
            {shown(step.output) ? <Payload label="Result" value={step.output} /> : null}
          </div>
        </details>
      ) : (
        head
      )}
    </li>
  );
}

/** What a step was given, or gave back, as JSON to read. */
export function Payload({ label, value }: { readonly label: string; readonly value: unknown }) {
  return (
    <div>
      <p className="text-[11px] font-medium text-subtle-foreground">{label}</p>
      {/* Focusable, so a keyboard can scroll it. */}
      <pre
        tabIndex={0}
        aria-label={label}
        className="mt-0.5 max-h-60 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11px] leading-snug break-words whitespace-pre-wrap text-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50"
      >
        {stepJson(value)}
      </pre>
    </div>
  );
}
