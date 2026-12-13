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
import { largestLimits, modelCatalog } from '../providers';
import { embedderFor } from '../providers/embeddings';
import { rerankerFor } from '../providers/reranker';
import { modelHealth } from '../routing/health';
import { findPassages, judgePassages, SEARCH_COUNT, type Retrieval } from './documents';
import { eventStream, SSE_HEADERS } from './events';
import {
  DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS,
  embedQuery,
  QUERY_EMBEDDING_TIMEOUT_MS,
} from './memory';
import { runTurn, settleWithin, type TurnDeps, type TurnRequest } from './turn';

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
  /**
   * The user had memory off at this conversation's last turn: its message isn't embedded, as
   * nothing would be looked up. One turn late when they switch it back on.
   */
  private memoryOff = false;

  /** Starts a turn. Returns its event stream, or a JSON error envelope if it can't start. */
  async start(request: TurnRequest): Promise<Response> {
    if (this.current) return refusal(new AppError('conflict', BUSY_MESSAGE), request.traceId);
    // Claimed before the first await, so a request that arrives meanwhile is refused.
    const turn = runningTurn();
    this.current = turn;
    try {
      const models = modelCatalog(this.env);
      const health = modelHealth(this.env);
      const { action } = request;
      // Refuse a message that no model can hold before anything is saved. The prompt here
      // lacks the user's time zone and style, which change its length by a few tokens at most.
      const system = chatSystemPrompt({ now: new Date() });
      const largest = largestLimits(models);
      if (!largest) {
        throw new AppError('provider_unavailable', 'No AI model is set up on this server yet.');
      }
      if (action.kind === 'send' && !messageFits(largest, system, action.content)) {
        throw new AppError('payload_too_large', MESSAGE_TOO_LONG);
      }
      const turns = turnRepo(userDb(this.env, request.accessToken));
      const embedder = embedderFor(this.env);
      // With Docs on, the documents are searched by the message's words and meaning.
      const scope = action.documents;
      const embeds = embedder !== undefined && (!this.memoryOff || scope !== undefined);
      // The search by meaning needs the embedding more than memories do.
      const embedding = {
        timeoutMs: scope ? DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS : QUERY_EMBEDDING_TIMEOUT_MS,
      };
      // First the models' state: how much of today's free allowance is left sets the daily
      // cap that saving the message checks (fair share). Beside it, a new message's
      // embedding, with which saving it also finds the user's memories.
      const [snapshot, query] = await Promise.all([
        health.snapshot(request.traceId, models.available),
        action.kind === 'send' && embeds
          ? embedQuery(embedder, action.content, request.traceId, embedding)
          : undefined,
      ]);
      // The search needs only the message and its embedding: it runs beside saving them.
      const searching =
        action.kind === 'send' && scope
          ? findPassages(
              turns,
              { text: action.content, query, scope, count: SEARCH_COUNT },
              request.traceId,
            )
          : undefined;
      let began = await (action.kind === 'send'
        ? turns.beginTurn(request.conversationId, action.parentId, action.content, {
            capacityLeft: snapshot.capacityLeft,
            query,
          })
        : turns.beginRegenerate(request.conversationId, action.assistantId, {
            capacityLeft: snapshot.capacityLeft,
          }));
      this.memoryOff = began.preferences?.memory_enabled === false;
      // A regenerated answer's question is known only now.
      const question = began.thread.at(-1);
      const message = question?.role === 'user' ? question.content : '';
      let recall = query;
      if (action.kind === 'regenerate' && embedder && (!this.memoryOff || scope)) {
        recall =
          message === ''
            ? undefined
            : await embedQuery(embedder, message, request.traceId, embedding);
        if (recall && !this.memoryOff) {
          try {
            began = { ...began, memories: await turns.matchMemories(recall) };
          } catch (error) {
            log('warn', 'memory_lookup_skipped', {
              traceId: request.traceId,
              error: serializeError(error),
            });
          }
        }
      }
      // The passages are reranked once the message is saved: a refused one costs nothing of
      // the free allowance everyone shares.
      let documents: Retrieval | undefined;
      if (scope) {
        const found = await (searching ??
          findPassages(
            turns,
            { text: message, query: recall, scope, count: SEARCH_COUNT },
            request.traceId,
          ));
        documents = await judgePassages(rerankerFor(this.env), message, found, {
          traceId: request.traceId,
          embedded: recall !== undefined,
          now: () => Date.now(),
        });
      }

      const { body, sink } = eventStream(() => {
        turn.controller.abort();
      });
      const deps: TurnDeps = {
        models,
        health: snapshot,
        reserveCall: (reservation) => health.reserve(reservation, request.traceId),
        reportCalls: (report) => health.report(report, request.traceId),
        turns,
        system: systemRepo(this.env),
        now: () => Date.now(),
        embedder,
        queryEmbedding: recall,
        documents,
      };
      const finished = runTurn(deps, request, began, sink, turn.controller.signal).then(
        (result) => {
          this.finish(turn);
          // The health report and the rolling summary come after the answer, off its path.
          this.ctx.waitUntil(result.followUp);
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
