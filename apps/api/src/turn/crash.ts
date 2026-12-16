import { AppError, INTERNAL_ERROR_MESSAGE } from '@nexus/core';
import type { SystemRepo } from '../db/system-repo';
import { log, serializeError } from '../log';
import type { EventSink } from './events';

/** The answer a crashed turn leaves open. */
export interface CrashedTurn {
  readonly ownerId: string;
  readonly assistantId: string;
  readonly traceId: string;
  /** When the turn started, epoch milliseconds. */
  readonly startedAt: number;
}

/**
 * After a turn crashed (a bug: the turn handles every failure it expects), says so in the
 * stream and closes the answer as failed (Phase 12). Otherwise the browser saw the connection
 * drop with no reason, and the answer stayed open: a reload showed it empty, with no Retry,
 * until the next message closed it. What streamed isn't kept: only the turn knew it.
 */
export async function closeCrashedTurn(
  system: Pick<SystemRepo, 'finalizeTurn'>,
  turn: CrashedTurn,
  sink: EventSink,
  now: () => number = Date.now,
): Promise<void> {
  const error = new AppError('internal', INTERNAL_ERROR_MESSAGE);
  sink.send(
    {
      type: 'error',
      error: {
        code: error.code,
        message: error.message,
        traceId: turn.traceId,
        retryable: error.retryable,
      },
    },
    { type: 'done', status: 'error' },
  );
  sink.close();
  try {
    // An answer the turn closed before it crashed stays as it was saved.
    const result = await system.finalizeTurn(turn.ownerId, turn.assistantId, {
      content: '',
      status: 'error',
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: Math.max(0, now() - turn.startedAt),
      traceId: turn.traceId,
      outcome: 'error',
      errorCode: error.code,
    });
    if (result !== 'saved') log('info', 'crashed_turn_already_closed', { traceId: turn.traceId });
  } catch (finalizeError) {
    log('error', 'crashed_turn_not_closed', {
      traceId: turn.traceId,
      error: serializeError(finalizeError),
    });
  }
}
