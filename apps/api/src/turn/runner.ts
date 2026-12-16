import {
  AppError,
  chatSystemPrompt,
  MESSAGE_TOO_LONG,
  messageFits,
  toErrorEnvelope,
  type WebPort,
} from '@nexus/core';
import { DurableObject } from 'cloudflare:workers';
import { attachmentFiles, documentFiles, systemRepo, type SystemRepo } from '../db/system-repo';
import { turnRepo, type TurnContext } from '../db/turn-repo';
import { userDb } from '../db/user-db';
import { log, serializeError } from '../log';
import { largestLimits, modelCatalog } from '../providers';
import { embedderFor } from '../providers/embeddings';
import { rerankerFor } from '../providers/reranker';
import { heldProbes, modelHealth } from '../routing/health';
import { switchedOffModels } from '../routing/switches';
import { coordinatorSearchState, webAccess, webPort } from '../web';
import { findPassages, judgePassages, SEARCH_COUNT, type Retrieval } from './documents';
import { closeCrashedTurn } from './crash';
import { eventStream, SSE_HEADERS } from './events';
import {
  DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS,
  embedQuery,
  QUERY_EMBEDDING_TIMEOUT_MS,
} from './memory';
import { loadPromptImages } from './images';
import { toolStores, type ToolStoreOptions } from './tools';
import {
  promptThread,
  resumeTurn,
  runTurn,
  settleWithin,
  type ResumeRequest,
  type TurnCaller,
  type TurnDeps,
  type TurnRequest,
} from './turn';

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
    const startedAt = Date.now();
    // The breakers' test calls the snapshot takes go back once the turn's calls are reported.
    let releaseProbes = (): Promise<void> => Promise.resolve();
    try {
      const models = modelCatalog(this.env);
      const health = modelHealth(this.env);
      const { action } = request;
      // Refuse a message that no model can hold before anything is saved. The prompt here is
      // the longest a turn sends (with memory off and Web on), less the user's time zone and
      // style, which change its length by a few tokens at most.
      const prompt = chatSystemPrompt({ now: new Date(), memoryOff: true, web: true });
      const largest = largestLimits(models);
      if (!largest) {
        throw new AppError('provider_unavailable', 'No AI model is set up on this server yet.');
      }
      const attached = action.kind === 'send' ? (action.attachments?.length ?? 0) : 0;
      if (action.kind === 'send' && !messageFits(largest, prompt, action.content, attached)) {
        throw new AppError('payload_too_large', MESSAGE_TOO_LONG);
      }
      const db = userDb(this.env, request.accessToken);
      const turns = turnRepo(db);
      const system = systemRepo(this.env);
      const embedder = embedderFor(this.env);
      const reranker = rerankerFor(this.env);
      // With Docs on, the documents are searched by the message's words and meaning.
      const scope = action.documents;
      const embeds = embedder !== undefined && (!this.memoryOff || scope !== undefined);
      // The search by meaning needs the embedding more than memories do.
      const embedding = {
        timeoutMs: scope ? DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS : QUERY_EMBEDDING_TIMEOUT_MS,
      };
      // First the models' state: how much of today's free allowance is left sets the daily
      // cap that saving the message checks (fair share). Beside it, a new message's
      // embedding, with which saving it also finds the user's memories. And the models an
      // administrator has switched off.
      const [snapshot, query, switchedOff] = await Promise.all([
        health.snapshot(request.traceId, models.available),
        action.kind === 'send' && embeds
          ? embedQuery(embedder, action.content, request.traceId, embedding)
          : undefined,
        switchedOffModels(userDb(this.env, request.accessToken), request.traceId),
      ]);
      releaseProbes = () => health.release(heldProbes(snapshot), request.traceId);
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
            attachments: action.attachments,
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
        documents = await judgePassages(reranker, message, found, {
          traceId: request.traceId,
          embedded: recall !== undefined,
          now: () => Date.now(),
        });
      }

      const images = await loadPromptImages(
        db,
        attachmentFiles(this.env),
        promptThread(began),
        request.traceId,
      );

      const { body, sink } = eventStream(() => {
        turn.controller.abort();
      });
      const deps: TurnDeps = {
        models,
        health: snapshot,
        switchedOff,
        reserveCall: (reservation) => health.reserve(reservation, request.traceId),
        reportCalls: (report) => health.report(report, request.traceId),
        turns,
        system,
        images,
        tools: this.toolsFor(request, began, { db, turns, system, embedder, reranker }),
        now: () => Date.now(),
        embedder,
        queryEmbedding: recall,
        documents,
        // Research implies Web on: it searches and reads too.
        web:
          action.web === true || action.research === true
            ? this.webFor(request, system)
            : undefined,
        reranker,
      };
      const settled = runTurn(deps, request, began, sink, turn.controller.signal);
      const crashed = {
        ownerId: request.userId,
        assistantId: began.assistant_message_id,
        traceId: request.traceId,
        startedAt,
      };
      this.ctx.waitUntil(
        this.settle(turn, settled, request.traceId, releaseProbes, () =>
          closeCrashedTurn(system, crashed, sink),
        ),
      );
      return new Response(body, { headers: SSE_HEADERS });
    } catch (error) {
      this.finish(turn);
      this.ctx.waitUntil(releaseProbes());
      return refusal(error, request.traceId);
    }
  }

  /**
   * Carries on an answer's agent run (ARCHITECTURE §5.3): with the user's decision on the call
   * it waits on, or at once after a request that did what it could. Returns the answer's event
   * stream, or a JSON error envelope if the run can't carry on.
   */
  async resume(request: ResumeRequest): Promise<Response> {
    if (this.current) return refusal(new AppError('conflict', BUSY_MESSAGE), request.traceId);
    // Claimed before the first await, so a request that arrives meanwhile is refused.
    const turn = runningTurn();
    this.current = turn;
    const startedAt = Date.now();
    // The breakers' test calls the snapshot takes go back once the turn's calls are reported.
    let releaseProbes = (): Promise<void> => Promise.resolve();
    try {
      const models = modelCatalog(this.env);
      const health = modelHealth(this.env);
      const system = systemRepo(this.env);
      // The run is the caller's, in this conversation, and waits for this: else nothing starts.
      const [snapshot, resumed, switchedOff] = await Promise.all([
        health.snapshot(request.traceId, models.available),
        system.resumeAgentRun(
          request.userId,
          request.conversationId,
          request.runId,
          request.decision,
        ),
        switchedOffModels(userDb(this.env, request.accessToken), request.traceId),
      ]);
      releaseProbes = () => health.release(heldProbes(snapshot), request.traceId);
      const db = userDb(this.env, request.accessToken);
      const turns = turnRepo(db);
      const embedder = embedderFor(this.env);
      const reranker = rerankerFor(this.env);
      const images = await loadPromptImages(
        db,
        attachmentFiles(this.env),
        promptThread(resumed.context),
        request.traceId,
      );
      const { body, sink } = eventStream(() => {
        turn.controller.abort();
      });
      const deps: TurnDeps = {
        models,
        health: snapshot,
        switchedOff,
        reserveCall: (reservation) => health.reserve(reservation, request.traceId),
        reportCalls: (report) => health.report(report, request.traceId),
        turns,
        system,
        images,
        tools: this.toolsFor(request, resumed.context, {
          db,
          turns,
          system,
          embedder,
          reranker,
        }),
        now: () => Date.now(),
        embedder,
        // Used only when the run had Web on: its saved state says so.
        web: this.webFor(request, system),
        reranker,
      };
      const settled = resumeTurn(deps, request, resumed, sink, turn.controller.signal);
      const crashed = {
        ownerId: request.userId,
        assistantId: resumed.context.assistant_message_id,
        traceId: request.traceId,
        startedAt,
      };
      this.ctx.waitUntil(
        this.settle(turn, settled, request.traceId, releaseProbes, () =>
          closeCrashedTurn(system, crashed, sink),
        ),
      );
      return new Response(body, { headers: SSE_HEADERS });
    } catch (error) {
      this.finish(turn);
      this.ctx.waitUntil(releaseProbes());
      return refusal(error, request.traceId);
    }
  }

  /** Where a turn's tools read and write: the user's own data, as the user (SECURITY §6). */
  private toolsFor(
    request: TurnCaller,
    began: TurnContext,
    stores: Pick<ToolStoreOptions, 'db' | 'turns' | 'system' | 'embedder' | 'reranker'>,
  ): TurnDeps['tools'] {
    const source = { conversationId: request.conversationId, messageId: began.user_message_id };
    return (scope) =>
      toolStores({
        ...stores,
        files: documentFiles(this.env),
        scope,
        userId: request.userId,
        source,
        traceId: request.traceId,
        now: () => Date.now(),
      });
  }

  /**
   * Where a turn's web tools search and read, with Web on: each search counts against the
   * user's daily share (`claim_web_search`) before it starts.
   */
  private webFor(request: TurnCaller, system: SystemRepo): WebPort {
    const { providers, fetcher } = webAccess(this.env);
    return webPort({
      providers,
      fetcher,
      state: coordinatorSearchState(this.env),
      claim: (capacityLeft) => system.claimWebSearch(request.userId, capacityLeft),
      traceId: request.traceId,
    });
  }

  /** Ends the turn once its answer is saved; the work after it runs off the answer's path. */
  private async settle(
    turn: RunningTurn,
    settled: Promise<{ readonly followUp: Promise<void> }>,
    traceId: string,
    releaseProbes: () => Promise<void>,
    closeCrashed: () => Promise<void>,
  ): Promise<void> {
    try {
      const result = await settled;
      this.finish(turn);
      // The health report and the rolling summary come after the answer, off its path; the
      // test calls the turn took and didn't use go back once its calls are reported.
      this.ctx.waitUntil(result.followUp.finally(releaseProbes));
    } catch (error) {
      this.finish(turn);
      log('error', 'turn_crashed', { traceId, error: serializeError(error) });
      // The stream says so and ends, and the answer is closed as failed.
      await closeCrashed();
      this.ctx.waitUntil(releaseProbes());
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
