'use client';

import type { FeedbackRequest } from '@nexus/shared';
import { CircleAlertIcon, RefreshCwIcon, ShuffleIcon } from 'lucide-react';
import { useState } from 'react';
import { BrandMark } from '@/components/shell/brand';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { fallbackText, formatDuration, modelLabel, savedErrorText } from '@/lib/chat/labels';
import { awaitedStep, runWaits, type ChatMessage, type Decision } from '@/lib/chat/state';
import { AgentTimeline } from './agent-timeline';
import { ApprovalCard, CarryOnRow } from './approval-card';
import { BranchNav } from './branch-nav';
import { CopyButton } from './copy-button';
import { FeedbackButtons } from './feedback-buttons';
import { ReadAloudButton } from './read-aloud';
import { Markdown } from './markdown';
import { MemoryChip } from './memory-chip';
import { SourceList, type OpenSource } from './sources';

interface AssistantMessageProps {
  readonly message: ChatMessage;
  /** This answer and the other answers to the same question. */
  readonly versions: readonly ChatMessage[];
  /** This answer is being written now. */
  readonly streaming: boolean;
  /** Some answer is being written: new turns and switching wait. */
  readonly busy: boolean;
  readonly onRegenerate: () => void;
  readonly onSelectVersion: (version: ChatMessage) => void;
  readonly onRate: (request: FeedbackRequest | null) => void;
  /** Opens a cited document at its passage; the same function between renders. */
  readonly onOpenSource?: OpenSource | undefined;
  /** Approves or denies the call the answer's task waits on. */
  readonly onDecide?: ((decision: Decision) => void) | undefined;
  /** Carries on a task that paused between requests. */
  readonly onCarryOn?: (() => void) | undefined;
  /** This answer's task is being carried on now: with this decision, or `carry_on`. */
  readonly resuming?: Decision | 'carry_on' | null | undefined;
}

/** An answer: unboxed Markdown, what became of it, and its trust strip. */
export function AssistantMessage({
  message,
  versions,
  streaming,
  busy,
  onRegenerate,
  onSelectVersion,
  onRate,
  onOpenSource,
  onDecide,
  onCarryOn,
  resuming = null,
}: AssistantMessageProps) {
  const empty = message.content === '';
  const failed = message.status === 'error';
  const index = versions.findIndex((version) => version.id === message.id);
  const { run } = message;
  // An open answer whose task waits for the user isn't finished: it has no actions yet.
  const open = message.status === 'pending' || message.status === 'streaming';
  const waiting = open && runWaits(run);
  const awaited = open ? awaitedStep(run) : undefined;
  const working = run !== null && run.steps.length > 0;
  return (
    <div className="flex gap-3">
      <BrandMark className="mt-0.5 size-6" />
      <div className="min-w-0 flex-1">
        <h2 className="sr-only">NEXUS said:</h2>
        {/* Not for an answer that never came: its outcome says what happened. */}
        {message.fallback && (streaming || !empty) ? (
          <p className="mb-2 flex items-start gap-1.5 text-xs text-subtle-foreground">
            <ShuffleIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            <span>{fallbackText(message.fallback, message.model, streaming)}</span>
          </p>
        ) : null}
        {run === null ? null : <AgentTimeline run={run} streaming={streaming} />}
        {streaming && empty && !working ? <Thinking /> : null}
        {empty ? null : (
          <Markdown
            text={message.content}
            streaming={streaming}
            citations={message.citations}
            onOpenSource={onOpenSource}
          />
        )}
        {awaited && onDecide ? (
          <ApprovalCard
            step={awaited}
            deciding={resuming === 'approve' || resuming === 'deny' ? resuming : null}
            disabled={busy && resuming === null}
            onDecide={onDecide}
          />
        ) : null}
        {open &&
        run?.status === 'paused' &&
        (!streaming || resuming === 'carry_on') &&
        onCarryOn ? (
          <CarryOnRow carrying={resuming === 'carry_on'} disabled={busy} onCarryOn={onCarryOn} />
        ) : null}

        {streaming || waiting ? null : (
          <>
            <SourceList
              citations={message.citations}
              checks={message.checks}
              onOpen={onOpenSource}
            />
            <Outcome message={message} busy={busy} onRetry={onRegenerate} />
            <div className="mt-1.5 flex flex-wrap items-center gap-0.5 text-xs text-subtle-foreground">
              {empty ? null : <CopyButton text={message.content} label="Copy answer" />}
              {empty ? null : <ReadAloudButton id={message.id} text={message.content} />}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Write a new answer"
                    disabled={busy}
                    onClick={onRegenerate}
                  >
                    <RefreshCwIcon aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Write a new answer</TooltipContent>
              </Tooltip>
              <BranchNav
                index={index}
                count={versions.length}
                noun="answer"
                disabled={busy}
                onSelect={(next) => {
                  const version = versions[next];
                  if (version) onSelectVersion(version);
                }}
              />
              {failed || empty ? null : (
                <FeedbackButtons feedback={message.feedback} onRate={onRate} />
              )}
              <MemoryChip memories={message.memories} forgotten={message.forgottenMemories} />
              <TrustFacts message={message} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Only facts measured for this answer: the model that wrote it and how long it took. */
function TrustFacts({ message }: { readonly message: ChatMessage }) {
  const model = modelLabel(message.model, message.provider);
  if (model === null && message.latencyMs === null) return null;
  return (
    <span className="ml-1.5 flex items-center gap-1.5">
      {model === null ? null : <span>{model}</span>}
      {message.latencyMs === null ? null : (
        <>
          {model === null ? null : <span aria-hidden="true">·</span>}
          <span>
            <span className="sr-only">took </span>
            {formatDuration(message.latencyMs)}
          </span>
        </>
      )}
    </span>
  );
}

/** What became of an answer that didn't simply complete. */
/**
 * An open answer older than this was interrupted: an agent task, the longest a turn may run,
 * stops at three minutes of work.
 */
const UNFINISHED_AFTER_MS = 10 * 60_000;

function Outcome({
  message,
  busy,
  onRetry,
}: {
  readonly message: ChatMessage;
  readonly busy: boolean;
  readonly onRetry: () => void;
}) {
  // When the answer was first shown here: an open one's age is read from it.
  const [shownAt] = useState(() => Date.now());
  let text: string | null = null;
  let traceId: string | undefined;
  let alert = false;
  if (message.status === 'error') {
    text = message.error?.message ?? savedErrorText(message.errorCode);
    traceId = message.error?.traceId;
    alert = true;
  } else if (message.interrupted) {
    text = 'The connection was interrupted, so this answer may be incomplete.';
    traceId = message.traceId;
    alert = true;
  } else if (message.status === 'cancelled') {
    text = 'Stopped.';
  } else if (message.status === 'complete' && message.content === '') {
    text = 'The model sent back an empty answer.';
    alert = true;
  } else if (message.status === 'pending' || message.status === 'streaming') {
    // An open answer this screen isn't streaming (Phase 12): another tab may be writing it,
    // or it was cut off with the server's work. No answer takes this long.
    const age = shownAt - Date.parse(message.createdAt);
    alert = age > UNFINISHED_AFTER_MS;
    text = alert
      ? 'This answer was interrupted before it was finished.'
      : 'This answer is still being written. Reload the page in a moment to see it.';
  }
  if (text === null) return null;

  if (!alert) return <p className="mt-1 text-xs text-subtle-foreground italic">{text}</p>;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
      <CircleAlertIcon className="size-4 shrink-0 text-destructive" aria-hidden="true" />
      <p className="min-w-0 flex-1">{text}</p>
      <Button variant="outline" size="sm" disabled={busy} onClick={onRetry}>
        Retry
      </Button>
      {traceId === undefined ? null : (
        <p className="w-full font-mono text-[11px] text-subtle-foreground">
          Trace ID: <span className="select-all">{traceId}</span>
        </p>
      )}
    </div>
  );
}

function Thinking() {
  return (
    <p className="flex h-7 items-center gap-2 text-sm text-muted-foreground">
      <span className="thinking-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      Thinking…
    </p>
  );
}
