import {
  AppError,
  chatSystemPrompt,
  MESSAGE_TOO_LONG,
  messageFits,
  toErrorEnvelope,
} from '@nexus/core';
import { DurableObject } from 'cloudflare:workers';
import { systemRepo } from '../db/system-repo';
import { turnRepo } from '../db/turn-repo';
import { userDb } from '../db/user-db';
import { log, serializeError } from '../log';
import { chatModels } from '../providers';
import { eventStream, SSE_HEADERS } from './events';
import { runTurn, settleWithin, type TurnRequest } from './turn';

export const BUSY_MESSAGE =
  'An answer is still being written in this conversation. Wait for it to finish, or stop it.';

/** How long a stop waits for the stopped answer to be saved. */
const STOP_WAIT_MS = 10_000;

interface RunningTurn {
  readonly controller: AbortController;
  /** Settles once the turn has ended and its answer is saved (or failed to save). */
  readonly ended: Promise<void>;
  readonly end: () => void;
}

function runningTurn(): RunningTurn {
  let end = (): void => undefined;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { controller: new AbortController(), ended, end };
}

/**
 * Runs the turns of one conversation, one at a time (ARCHITECTURE §5). There is one object per
 * user and conversation, named `${userId}:${conversationId}`, so a caller can only ever reach
 * their own. The answer streams from here through the Worker to the browser; when the browser
 * stops reading (a closed tab) or calls stop(), the model call is aborted and what was written
 * is saved as `cancelled`.
 */
export class TurnRunner extends DurableObject {
  private current: RunningTurn | undefined;

  /** Starts a turn. Returns its event stream, or a JSON error envelope if it can't start. */
  async start(request: TurnRequest): Promise<Response> {
    if (this.current) return refusal(new AppError('conflict', BUSY_MESSAGE), request.traceId);
    // Claimed before the first await, so a request that arrives meanwhile is refused.
    const turn = runningTurn();
    this.current = turn;
    try {
      const models = chatModels(this.env);
      const { action } = request;
      // Refuse a message that can never fit before anything is saved. The prompt here lacks
      // the user's time zone and style, which change its length by a few tokens at most.
      const system = chatSystemPrompt({ now: new Date() });
      if (action.kind === 'send' && !messageFits(models.chat.info, system, action.content)) {
        throw new AppError('payload_too_large', MESSAGE_TOO_LONG);
      }
      const turns = turnRepo(userDb(this.env, request.accessToken));
      const began =
        action.kind === 'send'
          ? await turns.beginTurn(request.conversationId, action.parentId, action.content)
          : await turns.beginRegenerate(request.conversationId, action.assistantId);

      const { body, sink } = eventStream(() => {
        turn.controller.abort();
      });
      const deps = { models, turns, system: systemRepo(this.env), now: () => Date.now() };
      const finished = runTurn(deps, request, began, sink, turn.controller.signal).then(
        (result) => {
          this.finish(turn);
          // The rolling summary is written after the answer, off the user's path.
          if (result.followUp) this.ctx.waitUntil(result.followUp);
        },
        (error: unknown) => {
          this.finish(turn);
          log('error', 'turn_crashed', { traceId: request.traceId, error: serializeError(error) });
          sink.close();
        },
      );
      this.ctx.waitUntil(finished);
      return new Response(body, { headers: SSE_HEADERS });
    } catch (error) {
      this.finish(turn);
      return refusal(error, request.traceId);
    }
  }

  /**
   * Stops the answer being written and waits (briefly) until it is saved, so the next message
   * can be sent at once. False when no answer was being written.
   */
  async stop(): Promise<boolean> {
    const turn = this.current;
    if (!turn) return false;
    turn.controller.abort();
    await settleWithin(turn.ended, STOP_WAIT_MS);
    return true;
  }

  private finish(turn: RunningTurn): void {
    if (this.current === turn) this.current = undefined;
    turn.end();
  }
}

/** A turn that could not start, as the API's JSON error envelope. */
function refusal(error: unknown, traceId: string): Response {
  const { status, body } = toErrorEnvelope(error, traceId);
  if (status >= 500) {
    log('error', 'turn_not_started', { traceId, error: serializeError(error) });
  } else {
    log('info', 'turn_refused', { traceId, code: body.error.code });
  }
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
