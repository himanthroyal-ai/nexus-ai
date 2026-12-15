'use client';

import type { RunStep } from '@nexus/shared';
import {
  CheckIcon,
  CirclePauseIcon,
  HandIcon,
  LoaderCircleIcon,
  PlayIcon,
  XIcon,
} from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { shown, stepTitle } from '@/lib/chat/steps';
import type { Decision } from '@/lib/chat/state';
import { Payload } from './agent-timeline';

const Spinner = () => <LoaderCircleIcon aria-hidden="true" className="motion-safe:animate-spin" />;

interface ApprovalCardProps {
  /** The step the task waits on: a call that would change the user's data. */
  readonly step: RunStep;
  /** The decision being sent now, if any. */
  readonly deciding: Decision | null;
  /** Another answer is being written. */
  readonly disabled: boolean;
  readonly onDecide: (decision: Decision) => void;
}

/**
 * An approval card (UI_DESIGN §5): exactly what the task would do, and Approve or Deny. Nothing
 * is done until the user approves; a new message cancels it.
 */
export function ApprovalCard({ step, deciding, disabled, onDecide }: ApprovalCardProps) {
  const id = useId();
  const off = disabled || deciding !== null;
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mt-3 rounded-xl border border-warning/40 bg-warning/5 px-3 py-2.5"
    >
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-medium">
        <HandIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
        Approve this?
      </h3>
      <p id={`${id}-action`} className="mt-1.5 text-sm break-words">
        {step.action ?? stepTitle(step)}
      </p>
      {shown(step.input) ? (
        <details className="mt-2">
          <summary className="w-fit cursor-pointer rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50">
            What it would use
          </summary>
          <div className="mt-1.5">
            <Payload label="Input" value={step.input} />
          </div>
        </details>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          aria-describedby={`${id}-action`}
          disabled={off}
          onClick={() => {
            onDecide('approve');
          }}
        >
          {deciding === 'approve' ? <Spinner /> : <CheckIcon aria-hidden="true" />}
          Approve
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-describedby={`${id}-action`}
          disabled={off}
          onClick={() => {
            onDecide('deny');
          }}
        >
          {deciding === 'deny' ? <Spinner /> : <XIcon aria-hidden="true" />}
          Deny
        </Button>
        <p className="text-xs text-subtle-foreground">
          Nothing is done until you approve. A new message cancels it.
        </p>
      </div>
    </section>
  );
}

/** A task that paused between requests, with no request carrying it on (after a reload). */
export function CarryOnRow({
  carrying,
  disabled,
  onCarryOn,
}: {
  /** Being carried on now. */
  readonly carrying: boolean;
  /** Another answer is being written. */
  readonly disabled: boolean;
  readonly onCarryOn: () => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-surface-2/60 px-3 py-2 text-sm">
      <CirclePauseIcon aria-hidden="true" className="size-4 shrink-0 text-subtle-foreground" />
      <p className="min-w-0 flex-1">This task paused before it finished.</p>
      <Button size="sm" variant="outline" disabled={disabled || carrying} onClick={onCarryOn}>
        {carrying ? <Spinner /> : <PlayIcon aria-hidden="true" />}
        Carry on
      </Button>
    </div>
  );
}
