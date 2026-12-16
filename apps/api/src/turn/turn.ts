import {
  AppError,
  buildContext,
  ChatModelError,
  chatSystemPrompt,
  checkCitations,
  cleanSummary,
  cleanTitle,
  contextDemand,
  documentChecks,
  estimateMessageTokens,
  estimateTokens,
  imagesNotShown,
  INTERNAL_ERROR_MESSAGE,
  isChatModelError,
  MEMORY_POLICY,
  memoryExtractionRequest,
  memorySignal,
  MESSAGE_TOO_LONG,
  parseMemoryExtraction,
  passageNumbers,
  planSummary,
  promptBudget,
  rankMemories,
  REQUEST_OVERHEAD_TOKENS,
  routeModels,
  SUMMARY_MAX_SHARE,
  summaryRequest,
  titleRequest,
  titleSource,
  type FinishReason,
  type ChatImage,
  type ChatMessage,
  type ChatModel,
  type ContextInput,
  type ContextLimits,
  type Context,
  type EmbeddingModel,
  type Exclusion,
  type ModelInfo,
  type ModelQuota,
  type NumberedPassage,
  type PassageNumbers,
  type RankedMemory,
  type RankedPassage,
  type Reranker,
  type Reservation,
  type RetrievalOutcome,
  type RouteContext,
  type RoutePlan,
  toolSet,
  type ToolSet,
  type WebPort,
  webPassage,
  webSources,
} from '@nexus/core';
import type { Check, Citation, DocumentScope, FallbackNotice, StreamEvent } from '@nexus/shared';
import type { CitationToSave, ResumedRun, SideCall, SystemRepo } from '../db/system-repo';
import type { ThreadRow, TurnContext, TurnRepo } from '../db/turn-repo';
import { log, serializeError } from '../log';
import type { ModelCatalog } from '../providers';
import { EMBEDDING_TIMEOUT_MS } from '../providers/embeddings';
import type { CallReport, HealthSnapshot } from '../routing/health';
import {
  agentInput,
  minimumRoom,
  readTurnState,
  runRoom,
  savedAnswer,
  waitEvent,
  writeAgentAnswer,
  type AgentAnswer,
  type ResearchSetup,
  type RunResult,
  type TurnState,
} from './agent';
import {
  announce,
  callLog,
  callResult,
  cutOffBy,
  cutOffChecks,
  exclusionReason,
  failedCall,
  failureFields,
  fallbackReason,
  FALLBACK_DEADLINE_MS,
  logFailure,
  MAX_ANSWER_CALLS,
  modelRef,
  outcomeOf,
  pause,
  RETRY_DELAY_MS,
  retriesSameModel,
  toUserError,
  usedTokens,
  type AnswerCall,
  type CallLog,
  type CutOff,
} from './calls';
import type { Retrieval } from './documents';
import type { EventSink } from './events';
import type { QueryEmbedding } from './memory';
import {
  countedWeb,
  RESEARCH_MIN_ROOM,
  researchCosts,
  researchInput,
  researchReranker,
  researchRoom,
} from './research';
import { readsUserData, readsWeb, turnTools, type ToolStores } from './tools';

export { FALLBACK_DEADLINE_MS, MAX_ANSWER_CALLS, RETRY_DELAY_MS, toUserError } from './calls';

/** What the user asked for. `documents`: Docs on, answer from these documents. */
export type TurnAction =
  | {
      readonly kind: 'send';
      readonly content: string;
      readonly parentId: string | null;
      /** The ready images the message sends, in order. */
      readonly attachments?: readonly string[] | undefined;
      readonly documents?: DocumentScope | undefined;
      /** Web on: the answer may search the web and read pages. */
      readonly web?: boolean | undefined;
      /**
       * Research on (Web, Research): the answer is researched on the web, a few searches and
       * the best pages they find (ARCHITECTURE §9, Research). It implies Web on.
       */
      readonly research?: boolean | undefined;
    }
  | {
      readonly kind: 'regenerate';
      readonly assistantId: string;
      readonly documents?: DocumentScope | undefined;
      readonly web?: boolean | undefined;
      readonly research?: boolean | undefined;
    };

/** Who asked, and from where: what the Worker verified about a request. */
export interface TurnCaller {
  readonly conversationId: string;
  readonly userId: string;
  readonly accessToken: string;
  readonly traceId: string;
  /** Where the request came from: Cloudflare's `request.cf.country` (ADR-016). */
  readonly country?: string | undefined;
}

/** What the Worker hands the TurnRunner: the verified caller and what they asked for. */
export interface TurnRequest extends TurnCaller {
  readonly action: TurnAction;
}

/** Carries on an answer's agent run, with the user's decision on the call it waits on. */
export interface ResumeRequest extends TurnCaller {
  readonly runId: string;
  readonly decision?: 'approve' | 'deny' | undefined;
}

export interface TurnDeps {
  /** The models this deployment can call. */
  readonly models: ModelCatalog;
  /** Model health and limits as the turn began: what the router knows (ARCHITECTURE §7). */
  readonly health: HealthSnapshot;
  /** The models an administrator has switched off: never routed to. */
  readonly switchedOff?: ReadonlySet<string> | undefined;
  /**
   * Reserves what a model call may use, as it starts. Never fails; resolves true once the
   * reservation is recorded.
   */
  readonly reserveCall: (reservation: Reservation) => Promise<boolean>;
  /** Reports what the turn's model calls did and used. Never fails. */
  readonly reportCalls: (report: CallReport) => Promise<void>;
  readonly turns: TurnRepo;
  readonly system: Pick<
    SystemRepo,
    'finalizeTurn' | 'saveSummary' | 'recordUsage' | 'saveMemories' | 'agentCheckpoint'
  >;
  /** Embeds new memories; absent when embeddings are unavailable (ARCHITECTURE §12). */
  readonly embedder?: EmbeddingModel | undefined;
  /** The message's embedding, made before the turn began, which found its memories. */
  readonly queryEmbedding?: QueryEmbedding | undefined;
  /** With Docs on: what searching the user's documents found for the message. */
  readonly documents?: Retrieval | undefined;
  /**
   * Where the turn's tools read and write, for the documents in its scope. Without it, only
   * the tools that need nothing of the user's are offered.
   */
  readonly tools?: ((scope: DocumentScope | undefined) => ToolStores) | undefined;
  /** Where the web tools search and read, for a turn with Web on (tests fake it). */
  readonly web?: WebPort | undefined;
  /** Ranks a research run's passages; absent when no reranker is set up. */
  readonly reranker?: Reranker | undefined;
  /**
   * The thread's images the prompt shows, by id, as read from Storage (loadPromptImages): one
   * missing is named in its message's text instead.
   */
  readonly images?: ReadonlyMap<string, ChatImage> | undefined;
  /** A random string for the fences around untrusted text (tests fix it). */
  readonly nonce?: () => string;
  /** The time in milliseconds. */
  readonly now: () => number;
  /** Waits before a retry; rejects with a `cancelled` error when `signal` aborts. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** A number from 0 up to 1, for the retry's jitter. */
  readonly random?: () => number;
}

/** How an answer ended. */
type AnswerStatus = 'complete' | 'cancelled' | 'error';
/** How a request of a turn ended: `paused` when its agent run waits. */
export type TurnStatus = AnswerStatus | 'paused';

export interface TurnResult {
  readonly status: TurnStatus;
  /** Work for after the answer: reporting model health, and updating the rolling summary. */
  readonly followUp: Promise<void>;
}

/** The most models a side task (a title, a summary) tries. */
const SIDE_TASK_MODELS = 2;
/** Room for the extraction's JSON, and for a reasoning model's thinking before it. */
const MEMORY_OUTPUT_TOKENS = 600;
const MEMORY_TIMEOUT_MS = 20_000;

const TITLE_OUTPUT_TOKENS = 256;
const TITLE_TIMEOUT_MS = 15_000;
/** How long the end of a turn waits for its title, which started with the answer. */
const TITLE_WAIT_MS = 3_000;
const SUMMARY_TIMEOUT_MS = 30_000;
/** What any side model must hold of a summary's request: its instructions and some turns. */
const SUMMARY_MINIMUM_PROMPT_TOKENS = 1_000;

/** A run whose saved state this code can't read, or whose conversation can't be read. */
const CANT_CARRY_ON = 'This task can’t carry on. Please ask again.';

/**
 * Runs one turn after begin_turn (or begin_regenerate) saved its messages. The router orders
 * the models (ARCHITECTURE §7); the answer streams from the first that works, with one write
 * per network read (ADR-015). A model that fails before its first word is tried once more, or
 * replaced by the next, and a `fallback` event says so. After the first word, a failure ends
 * the answer with an honest error. A message that needs tools (a sum, a date, the user's
 * documents) is answered by an agent run instead (ARCHITECTURE §5.3), whose steps stream as
 * they happen, and which may pause: for the user's approval, or for the next request. The
 * answer is saved, and the stream ends with `usage`, any `error`, and `done`. A first answer
 * also names the conversation. Aborting `signal` stops the answer; what was written is saved
 * as `cancelled`.
 */
export async function runTurn(
  deps: TurnDeps,
  request: TurnRequest,
  began: TurnContext,
  sink: EventSink,
  signal: AbortSignal,
): Promise<TurnResult> {
  const started = deps.now();
  const calls = callLog(deps, request.traceId);
  if (deps.queryEmbedding) calls.side.push(deps.queryEmbedding.call);
  if (deps.documents?.call) calls.side.push(deps.documents.call);
  const now = new Date(started);
  const webMode = webModeOf(request.action, deps);
  const prepared = prepare(() =>
    contextInput(
      began,
      now,
      fenceNonce(deps),
      memoryInput(deps, began, now),
      documentInput(deps),
      webMode,
      deps.images,
    ),
  );
  // The tools are chosen from the message, before anything untrusted is read (SECURITY §6.3).
  const scope = request.action.documents;
  const stores = deps.tools?.(scope);
  const numbers = passageNumbers();
  // With Web on, the pages its searches find, and those the user's message names, may be read.
  const web =
    webMode && deps.web && 'input' in prepared
      ? { port: deps.web, sources: webSources({ numbers, message: prepared.input.message }) }
      : undefined;
  // A research run is offered no tools: the app searches and reads for it.
  const tools =
    'input' in prepared && webMode !== 'research'
      ? offeredTools(deps, began, prepared.input.message, {
          documents: deps.documents !== undefined,
          stores,
          numbers,
          web,
        })
      : undefined;
  const nonce = fenceNonce(deps);
  let route = routeAnswer(
    deps,
    request,
    began,
    prepared,
    webMode === 'research'
      ? { tools: toolSet([]), nonce, research: true }
      : tools && tools.tools.length > 0
        ? { tools, nonce }
        : undefined,
  );
  if (route.run && !route.run.research && route.plan.models.length === 0) {
    // No model can use the tools now: the answer is written without them.
    log('info', 'tools_unroutable', {
      traceId: request.traceId,
      tools: route.run.tools.tools.map((tool) => tool.name),
    });
    route = routeAnswer(deps, request, began, prepared);
  }
  const pinNotice = startStream(sink, request, began, route);
  // Naming runs beside the answer, so the title is usually ready when the answer is.
  const naming = began.title === '' ? nameConversation(deps, request, began, calls) : undefined;

  const { run, input } = route;
  const retrieval = deps.documents && {
    outcome: deps.documents.outcome,
    wordsOnly: deps.documents.wordsOnly === true,
  };
  let written: Written;
  if (run && input) {
    const answer = await writeAgentAnswer(
      deps,
      {
        runId: crypto.randomUUID(),
        userId: request.userId,
        traceId: request.traceId,
        tools: run.tools,
        numbers,
        input,
        plan: route.plan,
        failure: route.failure,
        roomTokens: run.roomTokens,
        nonce,
        notice: pinNotice,
        documents: scope && retrieval && { scope, ...retrieval },
        webSources: web?.sources,
        research: run.research && web ? researchSetup(deps, web.port, calls, request) : undefined,
        start: {
          conversationId: request.conversationId,
          messageId: began.assistant_message_id,
          goal: input.message,
          kind: request.action.kind,
        },
      },
      calls,
      sink,
      signal,
    );
    written = fromRun(answer);
  } else {
    const answer = await writeAnswer(deps, request, route, calls, sink, signal, started);
    written = fromPlain(deps, answer, { started, signal, pinNotice });
  }
  return finishTurn(deps, request, began, written, {
    calls,
    sink,
    signal,
    naming,
    kind: request.action.kind,
    task: route.plan.task,
    retrieval,
    web: web !== undefined,
    stores,
    images: imageCount(route.input) > 0,
  });
}

/**
 * Carries a turn's agent run on (ARCHITECTURE §5.3): with the user's decision on the call it
 * waited on, or at once after a request that did what it could. resume_agent_run gave the run
 * and its turn's context; the run's prompts hold what its first one held, its passages keep
 * their numbers, and it keeps its tools. The stream goes on from where the last one stopped,
 * and ends as a turn's does.
 */
export async function resumeTurn(
  deps: TurnDeps,
  request: ResumeRequest,
  resumed: ResumedRun,
  sink: EventSink,
  signal: AbortSignal,
): Promise<TurnResult> {
  const started = deps.now();
  const calls = callLog(deps, request.traceId);
  const began = resumed.context;
  const state = readTurnState(resumed.run.state);
  const documents = state?.documents;
  const stores = deps.tools?.(documents?.scope);
  // Its passages that still exist, then the web pages it saved: each keeps its number.
  const numbers = passageNumbers(
    [
      ...resumed.passages.map(({ passage }) => ({ ...passage, rerankScore: null })),
      ...(state?.web?.pages.map(webPassage) ?? []),
    ],
    resumed.run.passageIds,
  );
  // The passages its first prompt held, with their numbers: those still there.
  const held = numbers.numbered().filter(({ n }) => n <= (documents?.first ?? 0));
  const now = new Date(started);
  const prepared: Prepared = state
    ? prepare(() =>
        contextInput(
          began,
          now,
          fenceNonce(deps),
          heldMemories(deps, began),
          documents && {
            outcome: documents.outcome,
            passages: held.map(({ passage }) => passage),
            numbers: held.map(({ n }) => n),
            nonce: fenceNonce(deps),
          },
          state.web === undefined || deps.web === undefined
            ? undefined
            : state.research
              ? 'research'
              : 'search',
          deps.images,
        ),
      )
    : { failure: new AppError('internal', CANT_CARRY_ON) };
  const web =
    state?.web && deps.web && 'input' in prepared
      ? {
          port: deps.web,
          sources: webSources({ numbers, message: prepared.input.message, saved: state.web }),
        }
      : undefined;
  const tools =
    state?.agent && 'input' in prepared
      ? offeredTools(deps, began, prepared.input.message, {
          documents: documents !== undefined,
          stores,
          numbers,
          names: state.tools,
          web,
        })
      : undefined;
  // The run keeps its nonce and its room, and a research run needs the web it was given.
  const running: RunRouting | undefined = state?.research
    ? web && {
        tools: toolSet([]),
        nonce: state.research.nonce,
        research: true,
        roomTokens: state.roomTokens,
      }
    : state?.agent && tools && { tools, nonce: state.agent.nonce, roomTokens: state.roomTokens };
  const route = routeAnswer(deps, request, began, prepared, running);
  const pinNotice = startStream(sink, request, began, route);

  const { run, input } = route;
  let written: Written;
  if (state && running && run && input) {
    const answer = await writeAgentAnswer(
      deps,
      {
        runId: resumed.run.id,
        userId: request.userId,
        traceId: request.traceId,
        tools: run.tools,
        numbers,
        input,
        plan: route.plan,
        failure: route.failure,
        roomTokens: run.roomTokens,
        nonce: running.nonce,
        notice: pinNotice,
        documents: documents && {
          scope: documents.scope,
          outcome: documents.outcome,
          wordsOnly: documents.wordsOnly,
        },
        webSources: web?.sources,
        research: run.research && web ? researchSetup(deps, web.port, calls, request) : undefined,
        resume: { state, first: held, decision: request.decision },
      },
      calls,
      sink,
      signal,
    );
    written = fromRun(answer);
  } else {
    // Its answer ends with an error, which ends the run (end_answer_runs).
    const failure =
      'failure' in prepared ? prepared.failure : new AppError('internal', CANT_CARRY_ON);
    log('error', 'agent_not_resumed', {
      traceId: request.traceId,
      runId: resumed.run.id,
      readable: state !== undefined,
      error: serializeError(failure),
    });
    written = unresumed(state, resumed.run.state, failure);
  }
  return finishTurn(deps, request, began, written, {
    calls,
    sink,
    signal,
    naming: undefined,
    kind: state?.kind ?? 'send',
    task: route.plan.task,
    retrieval: documents && { outcome: documents.outcome, wordsOnly: documents.wordsOnly },
    web: state?.web !== undefined,
    stores,
    images: imageCount(route.input) > 0,
  });
}

// ── Finishing a turn's request ──────────────────────────────────────────────────────────────

/** An answer as written, plainly or by an agent run, for the turn to finish. */
interface Written {
  /** The answer to save, before its citations are checked. */
  readonly text: string;
  /** The answer as the user saw it stream. */
  readonly streamed: string;
  /** This request's model calls, in order: only the last wrote the end of the answer. */
  readonly calls: readonly AnswerCall[];
  /** The last prompt, and the limits of the model that wrote the answer (for the summary). */
  readonly context: Context | undefined;
  readonly limits: ContextLimits | undefined;
  readonly usage: { readonly input: number; readonly output: number };
  /** The provider reported what the answer used (a plain answer). */
  readonly reported?: boolean | undefined;
  /** When the first words came, and how long the answer took, from the turn's start. */
  readonly firstTokenMs: number | undefined;
  readonly totalMs: number;
  /** Why the answer failed or stopped; undefined when it completed, or a run waits. */
  readonly failure: unknown;
  /** The first switch to another model the user was told of. */
  readonly notice: FallbackNotice | undefined;
  /** The first model called, when another one wrote the answer. */
  readonly fallbackFrom: string | undefined;
  /** The memories its prompt held, when it wrote anything. */
  readonly memories: readonly RankedMemory[];
  /** The passages it may cite, by their numbers, when it wrote anything. */
  readonly passages: readonly NumberedPassage[];
  /** What a run's own checks found. */
  readonly checks: readonly Check[];
  readonly run?: RunResult | undefined;
}

/** How a turn's request finishes, besides its answer. */
interface Finishing {
  readonly calls: CallLog;
  readonly sink: EventSink;
  readonly signal: AbortSignal;
  /** The conversation's naming, which started with the answer. */
  readonly naming: Promise<string | undefined> | undefined;
  /** What the user asked for: only a new message has new memories in it. */
  readonly kind: TurnAction['kind'];
  readonly task: RoutePlan['task'];
  /** With Docs on: what searching the documents for the message came to. */
  readonly retrieval:
    { readonly outcome: RetrievalOutcome; readonly wordsOnly: boolean } | undefined;
  /** Web was on: the answer may cite web pages. */
  readonly web: boolean;
  /** The tools' stores: what their calls to models cost is recorded with the turn's. */
  readonly stores: ToolStores | undefined;
  /** The prompt showed the user's pictures. */
  readonly images: boolean;
}

/**
 * Finishes a request of a turn. A run that waits was saved: the stream says what it waits for,
 * and ends paused. Otherwise the answer is saved, its citations checked, before the stream says
 * `done`; then, off the user's path, the calls' report, the title, the summary, what's worth
 * remembering from a new message, and what all those cost.
 */
async function finishTurn(
  deps: TurnDeps,
  request: TurnCaller,
  began: TurnContext,
  written: Written,
  finishing: Finishing,
): Promise<TurnResult> {
  const { calls, sink, signal, naming } = finishing;
  const { failure, text, run } = written;
  const last = written.calls.at(-1);
  if (finishing.stores) calls.side.push(...finishing.stores.sideCalls);

  if (run?.waits) {
    const title = naming ? await settleWithin(naming, TITLE_WAIT_MS) : undefined;
    const events: StreamEvent[] = [];
    if (title !== undefined) events.push({ type: 'title', title });
    events.push(waitEvent(run.id, run.waits.approval), { type: 'done', status: 'paused' });
    sink.send(...events);
    sink.close();
    log('info', 'turn', {
      traceId: request.traceId,
      kind: finishing.kind,
      status: 'paused',
      runId: run.id,
      waits: run.waits.approval ? 'approval' : 'next_request',
      model: last?.model.id,
      task: finishing.task,
      calls: written.calls.length,
      steps: run.steps,
      totalMs: written.totalMs,
    });
    const followUp = (async () => {
      await calls.flush();
      if (naming) await naming;
      await Promise.all([calls.flush(), recordSideCalls(deps, request, calls.side)]);
    })();
    return { status: 'paused', followUp };
  }

  const status: AnswerStatus =
    failure === undefined ? 'complete' : signal.aborted ? 'cancelled' : 'error';
  const userError = status === 'error' ? toUserError(failure) : undefined;
  if (userError) logFailure(request.traceId, failure);

  const { usage, totalMs, fallbackFrom } = written;
  const usedMemories = written.memories;
  // With Docs or Web on: the answer without invented citations, what it cites, and what was
  // checked.
  const sourced =
    finishing.retrieval || finishing.web
      ? answerSources(finishing.retrieval, text, written.passages)
      : undefined;
  const finalText = sourced?.text ?? text;
  // The user's own passages: web pages are public, and never private context.
  const passages = written.passages
    .map(({ passage }) => passage)
    .filter((passage) => passage.web === undefined);
  const flaggedPages = written.passages.filter(
    ({ passage }) => passage.web !== undefined && passage.flagged,
  ).length;
  const checks =
    sourced?.checks !== undefined || written.checks.length > 0
      ? [...(sourced?.checks ?? []), ...written.checks]
      : undefined;
  // The answer was written from the user's memories, documents or pictures (ADR-016).
  const privateContext =
    usedMemories.length > 0 || passages.length > 0 || run?.readPrivate === true || finishing.images;
  if (passages.some((passage) => passage.flagged) || flaggedPages > 0) {
    // A security event (SECURITY §6.4): the passage went in marked, and only as data.
    log('warn', 'flagged_passage_used', {
      traceId: request.traceId,
      flagged: passages.filter((passage) => passage.flagged).length,
      webPages: flaggedPages,
    });
  }

  // Save before saying "done", so a reload shows exactly what the stream showed.
  let saved = false;
  try {
    const result = await deps.system.finalizeTurn(request.userId, began.assistant_message_id, {
      content: finalText,
      status,
      provider: last?.model.provider,
      model: last?.model.id,
      inputTokens: usage.input,
      outputTokens: usage.output,
      latencyMs: totalMs,
      traceId: request.traceId,
      outcome:
        status === 'error'
          ? outcomeOf(last?.error ?? failure)
          : fallbackFrom === undefined
            ? 'ok'
            : 'fallback',
      fallbackFrom,
      fallbackNotice: written.notice,
      // A run's replies before its last one count with the answer, unless they failed.
      failedCalls: written.calls
        .slice(0, -1)
        .filter((call) => call.error !== undefined)
        .map(failedCall),
      errorCode: userError?.code,
      memoryIds: usedMemories.map((memory) => memory.id),
      citations: sourced?.citations,
      checks,
      privateContext,
    });
    saved = result === 'saved';
    // Only a turn that began later closes an open answer, and turns here run one at a time.
    if (!saved) log('warn', 'turn_already_closed', { traceId: request.traceId });
  } catch (error) {
    log('error', 'turn_not_saved', { traceId: request.traceId, error: serializeError(error) });
  }

  const title = naming ? await settleWithin(naming, TITLE_WAIT_MS) : undefined;
  const finalStatus: AnswerStatus = saved ? status : 'error';
  const shownError = saved
    ? userError
    : new AppError('internal', 'The answer could not be saved. Please try again.');
  const events: StreamEvent[] = [];
  if (finalText !== written.streamed) events.push({ type: 'revised', content: finalText });
  if (saved && sourced && sourced.citations.length > 0) {
    events.push({ type: 'citations', citations: sourced.citations.map(citationEvent) });
  }
  if (saved && checks) events.push({ type: 'checks', checks });
  if (title !== undefined) events.push({ type: 'title', title });
  if (saved && usedMemories.length > 0) {
    events.push({
      type: 'memories',
      memories: usedMemories.map(({ id, kind, content }) => ({ id, kind, content })),
    });
  }
  events.push({
    type: 'usage',
    inputTokens: usage.input,
    outputTokens: usage.output,
    firstTokenMs: written.firstTokenMs ?? totalMs,
    totalMs,
  });
  if (shownError) {
    events.push({
      type: 'error',
      error: {
        code: shownError.code,
        message: shownError.message,
        traceId: request.traceId,
        retryable: shownError.retryable,
      },
    });
  }
  events.push({ type: 'done', status: finalStatus });
  sink.send(...events);
  sink.close();

  log('info', 'turn', {
    traceId: request.traceId,
    kind: finishing.kind,
    status: finalStatus,
    model: last?.model.id,
    task: finishing.task,
    calls: written.calls.length,
    runId: run?.id,
    steps: run?.steps,
    fallbackFrom,
    memories: usedMemories.length,
    documents: finishing.retrieval?.outcome,
    passages: passages.length,
    webPages: written.passages.length - passages.length,
    cited: sourced?.citations.length,
    verified: sourced?.citations.filter((citation) => citation.verified === true).length,
    notChecked: sourced?.citations.filter((citation) => citation.verified === null).length,
    invented: sourced?.invented,
    estimatedPromptTokens: written.context?.promptTokens,
    inputTokens: usage.input,
    outputTokens: usage.output,
    providerReportedUsage: written.reported,
    historyOmitted: written.context?.omitted,
    firstTokenMs: written.firstTokenMs,
    totalMs,
  });

  // Off the user's path: the answer's report, then the title's and the summary's, what's
  // worth remembering from a new message, and what all those cost.
  const followUp = (async () => {
    await calls.flush();
    if (naming) await naming;
    if (finalStatus === 'complete' && written.limits) {
      const privateHistory = began.private_context || privateContext;
      await updateSummary(deps, request, began, finalText, written.limits, calls, privateHistory);
    }
    // A run that saved a memory did what the user asked: nothing more is taken from it.
    if (saved && finalStatus !== 'error' && finishing.kind === 'send' && !run?.savedMemory) {
      await rememberTurn(deps, request, began, calls);
    }
    await Promise.all([calls.flush(), recordSideCalls(deps, request, calls.side)]);
  })();
  return { status: finalStatus, followUp };
}

/** A plain answer, for the turn to finish. */
function fromPlain(
  deps: TurnDeps,
  answer: Answer,
  options: {
    readonly started: number;
    readonly signal: AbortSignal;
    readonly pinNotice: FallbackNotice | undefined;
  },
): Written {
  const { text, context } = answer;
  const errored = answer.failure !== undefined && !options.signal.aborted;
  const wrote = text !== '';
  return {
    text,
    streamed: text,
    calls: answer.calls,
    context,
    limits: answer.limits,
    usage: answer.reported ?? estimatedUsage(errored, context, text),
    reported: answer.reported !== undefined,
    firstTokenMs:
      answer.firstTokenAt === undefined ? undefined : answer.firstTokenAt - options.started,
    totalMs: deps.now() - options.started,
    failure: answer.failure,
    notice: options.pinNotice ?? answer.notice,
    fallbackFrom: fallbackOrigin(answer.calls),
    // The memories and passages in the prompt of the model that wrote the answer.
    memories: wrote ? (context?.memories ?? []) : [],
    passages: wrote
      ? (context?.passages ?? []).map((passage, index) => ({ n: index + 1, passage }))
      : [],
    checks: errored ? [] : cutOffChecks(answer.cut),
  };
}

/** A request of an agent run, for the turn to finish, or to pause. */
function fromRun(answer: AgentAnswer): Written {
  const { run, text } = answer;
  const last = answer.calls.at(-1)?.model.id;
  const wrote = text !== '';
  return {
    text,
    streamed: answer.streamed,
    calls: answer.calls,
    context: answer.context,
    limits: answer.limits,
    usage: run.usage,
    firstTokenMs: run.firstTokenMs,
    totalMs: run.elapsedMs,
    failure: answer.failure,
    notice: run.notice,
    fallbackFrom:
      run.firstModel !== undefined && last !== undefined && last !== run.firstModel
        ? run.firstModel
        : undefined,
    memories: wrote ? run.memories : [],
    passages: wrote ? run.passages : [],
    checks: run.checks,
    run,
  };
}

/** A run that can't carry on: its answer so far, which ends with an error. */
function unresumed(state: TurnState | undefined, saved: unknown, failure: unknown): Written {
  const text = state?.agent?.answer ?? state?.research?.answer ?? savedAnswer(saved);
  return {
    text,
    streamed: text,
    calls: [],
    context: undefined,
    limits: undefined,
    usage: state?.usage ?? { input: 0, output: 0 },
    firstTokenMs: state?.firstTokenMs,
    totalMs: state?.elapsedMs ?? 0,
    failure,
    notice: state?.notice,
    fallbackFrom: undefined,
    memories: [],
    passages: [],
    checks: [],
  };
}

/**
 * Starts the stream: the messages, and the first model to try. When the model the user chose
 * can't answer, a `fallback` event says so; the notice is returned, to be saved with the answer.
 */
function startStream(
  sink: EventSink,
  request: TurnCaller,
  began: TurnContext,
  route: AnswerRoute,
): FallbackNotice | undefined {
  const first = route.plan.models[0];
  sink.send({
    type: 'meta',
    conversationId: request.conversationId,
    userMessageId: began.user_message_id,
    assistantMessageId: began.assistant_message_id,
    ...(first && { model: modelRef(first) }),
    traceId: request.traceId,
  });
  const pin = route.plan.pinnedUnavailable;
  const pinNotice = first && pin ? { from: pin.id, reason: exclusionReason(pin) } : undefined;
  if (first && pinNotice) announce(sink, request.traceId, { to: first, ...pinNotice });
  return pinNotice;
}

/**
 * The tools a turn offers, chosen from its message and the answer before it (SECURITY §6.3):
 * none for most messages. A run carried on keeps the tools it was offered.
 */
function offeredTools(
  deps: TurnDeps,
  began: TurnContext,
  message: string,
  options: {
    readonly documents: boolean;
    readonly stores: ToolStores | undefined;
    readonly numbers: PassageNumbers;
    readonly names?: readonly string[] | undefined;
    readonly web?: Parameters<typeof turnTools>[0]['web'];
  },
): ToolSet {
  return turnTools({
    message,
    lastAnswer: began.thread.slice(0, -1).findLast((row) => row.role === 'assistant')?.content,
    timeZone: began.timezone,
    documents: options.documents,
    memory: began.preferences?.memory_enabled !== false && deps.embedder !== undefined,
    stores: options.stores,
    numbers: options.numbers,
    names: options.names,
    web: options.web,
  });
}

/** The prompt's parts, or why they can't be had. */
type Prepared = { readonly input: Omit<ContextInput, 'limits'> } | { readonly failure: unknown };

function prepare(parts: () => Omit<ContextInput, 'limits'>): Prepared {
  try {
    return { input: parts() };
  } catch (failure) {
    return { failure };
  }
}

/** A run's memories, in the order its first prompt held them: ranked once, as it began. */
function heldMemories(deps: TurnDeps, began: TurnContext): ContextInput['memories'] {
  if (began.preferences?.memory_enabled === false || began.memories.length === 0) {
    return undefined;
  }
  return {
    ranked: began.memories.map((memory) => ({ ...memory, score: 1 })),
    nonce: fenceNonce(deps),
  };
}

// ── Choosing the models (ARCHITECTURE §7) ───────────────────────────────────────────────────

/** The user's choice: the conversation's model, else their default. `auto` means none. */
function pinnedModel(began: TurnContext): string | undefined {
  const chosen = began.model_preference ?? began.preferences?.default_model ?? 'auto';
  return chosen === 'auto' ? undefined : chosen;
}

function routeContext(deps: TurnDeps, request: TurnCaller, began: TurnContext): RouteContext {
  return {
    available: deps.models.available,
    disabled: deps.switchedOff,
    trainingConsent: began.preferences?.allow_training_providers === true,
    country: request.country,
    health: deps.health.health,
    quota: deps.health.quota,
    now: deps.now(),
  };
}

interface AnswerRoute {
  readonly plan: RoutePlan;
  /** The prompt's parts, to fit to each model in turn. Absent when the thread can't be read. */
  readonly input: Omit<ContextInput, 'limits'> | undefined;
  /** Why no model can answer, when none can. */
  readonly failure: unknown;
  /**
   * For a run: its tools (none for a research run), and the room its messages, or its sources,
   * may take in each prompt.
   */
  readonly run?:
    | { readonly tools: ToolSet; readonly roomTokens: number; readonly research: boolean }
    | undefined;
}

/** A run to route: its tools and its nonce, and its room once it has one. */
interface RunRouting {
  readonly tools: ToolSet;
  readonly nonce: string;
  /** A research run: no tools, and the research rules. */
  readonly research?: boolean | undefined;
  /** A run carried on keeps its room. */
  readonly roomTokens?: number | undefined;
}

/** Research on, and the conversation too long for the sources beside it in any model. */
const TOO_LONG_TO_RESEARCH =
  'This conversation is too long to research in. Start a new one, or turn Research off.';

/**
 * The models to try for the answer, best first, and the prompt to send them. An agent run's
 * prompt holds its rules, and its models must call tools and hold its room beside the prompt.
 * A research run's holds the research rules, and its models must hold the sources' room.
 */
function routeAnswer(
  deps: TurnDeps,
  request: TurnCaller,
  began: TurnContext,
  prepared: Prepared,
  run?: RunRouting,
): AnswerRoute {
  if (!('input' in prepared)) {
    return {
      plan: { task: 'chat', models: [], excluded: [] },
      input: undefined,
      failure: prepared.failure,
    };
  }
  const research = run?.research === true;
  const room = run
    ? (run.roomTokens ?? (research ? RESEARCH_MIN_ROOM : minimumRoom(run.tools)))
    : 0;
  const route = (parts: Omit<ContextInput, 'limits'>) => {
    const input = !run
      ? parts
      : research
        ? researchInput(parts, run.nonce)
        : agentInput(parts, run.nonce, run.tools);
    const demand = contextDemand(input);
    const images = imageCount(input) > 0;
    const plan = routeModels(
      {
        purpose: 'chat',
        text: input.message,
        promptTokens: demand.promptTokens + room,
        minimumPromptTokens: demand.minimumPromptTokens + room,
        // Images go only to a model that can see.
        ...((images || (run && !research)) && {
          needs: [
            ...(run && !research ? (['tools'] as const) : []),
            ...(images ? (['vision'] as const) : []),
          ],
        }),
        // A run that reads the web wants a model suited to research.
        ...(run && (research || readsWeb(run.tools)) && { webSearch: true }),
        // A prompt with memories, passages from documents or the user's pictures never goes to
        // a provider that may train on it, nor does one whose history was written from them,
        // nor a run whose tools read the user's documents (ADR-016).
        privateContext:
          input.memories !== undefined ||
          (input.documents?.passages.length ?? 0) > 0 ||
          images ||
          began.private_context ||
          (run !== undefined && readsUserData(run.tools)),
        pinned: pinnedModel(began),
      },
      routeContext(deps, request, began),
      deps.models.models,
    );
    return { input, demand, plan, images };
  };
  let routed = route(prepared.input);
  // Only earlier messages show images, and no model that can see is free: the answer is
  // written without them, each named in its message instead.
  if (routed.plan.models.length === 0 && routed.images && !prepared.input.images?.length) {
    routed = route(withoutImages(prepared.input));
  }
  const { input, demand, plan } = routed;
  let failure: AppError | undefined;
  if (plan.models.length === 0) {
    failure = noModelError(plan, deps.health.quota, deps.now(), routed.images);
    if (research && failure.code === 'payload_too_large') {
      failure = new AppError('payload_too_large', TOO_LONG_TO_RESEARCH);
    }
  }
  return {
    plan,
    input,
    failure,
    ...(run && {
      run: {
        tools: run.tools,
        research,
        roomTokens:
          run.roomTokens ??
          (research
            ? researchRoom(plan.models, demand.minimumPromptTokens)
            : runRoom(plan.models, room, demand.minimumPromptTokens)),
      },
    }),
  };
}

/** The message sends pictures, and no model that can see them can take it. */
export const NO_VISION_MODEL =
  'No AI model that can see pictures is available right now. Try again in a few minutes, or ' +
  'send the message without its pictures.';

/** Why no model could take the turn, in words the user can act on. */
function noModelError(
  plan: RoutePlan,
  quota: ReadonlyMap<string, ModelQuota>,
  now: number,
  images = false,
): AppError {
  const reasons = new Set<Exclusion>(plan.excluded.map((entry) => entry.reason));
  if (reasons.has('exhausted') || reasons.has('minute_tokens')) {
    // The first of them to free up: a model short of tokens this minute has them within one.
    const frees = plan.excluded.map((entry) =>
      entry.reason === 'minute_tokens'
        ? now + 60_000
        : entry.reason === 'exhausted'
          ? (quota.get(entry.id)?.exhaustedUntil ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY,
    );
    return new AppError(
      'provider_unavailable',
      `The free AI models have reached their limits for now. ${tryAgainIn(Math.min(...frees) - now)}`,
    );
  }
  if (reasons.has('too_small') && !reasons.has('breaker_open')) {
    return new AppError('payload_too_large', MESSAGE_TOO_LONG);
  }
  if (images) return new AppError('provider_unavailable', NO_VISION_MODEL);
  return new AppError(
    'provider_unavailable',
    'The AI models are unavailable right now. Try again in a moment.',
  );
}

/** When to try again, in round numbers: "in a minute", "in about 20 minutes", "in about 3 hours". */
export function tryAgainIn(ms: number): string {
  if (!Number.isFinite(ms)) return 'Try again later.';
  if (ms <= 90_000) return 'Try again in a minute.';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `Try again in about ${String(minutes)} minutes.`;
  const hours = Math.round(minutes / 60);
  return `Try again in about ${String(hours)} ${hours === 1 ? 'hour' : 'hours'}.`;
}

// ── Writing the answer, with retries and fallbacks ──────────────────────────────────────────

interface Answer {
  readonly text: string;
  /** Every call made, in order: only the last can have written text. */
  readonly calls: readonly AnswerCall[];
  /** The last call's prompt. */
  readonly context: Context | undefined;
  /** The limits of the model that wrote the answer, for the summary. */
  readonly limits: ContextLimits | undefined;
  readonly reported: { input: number; output: number } | undefined;
  readonly firstTokenAt: number | undefined;
  /** Why the answer failed; undefined when it completed. */
  readonly failure: unknown;
  /** The first switch to another model, as the user was told. */
  readonly notice?: FallbackNotice | undefined;
  /** The model stopped before the answer was done (Phase 12). */
  readonly cut?: CutOff | undefined;
}

/**
 * Streams the answer from the first model that works (ARCHITECTURE §5.1). Before a model's
 * first word, an outage or an unreadable reply earns it one more try after a short random
 * pause; then, or after any other failure, the next model takes over, and a `fallback` event
 * tells the user. After the first word, nothing is retried: the user sees what was written
 * and an honest error.
 */
async function writeAnswer(
  deps: TurnDeps,
  request: TurnCaller,
  route: AnswerRoute,
  modelCalls: CallLog,
  sink: EventSink,
  signal: AbortSignal,
  started: number,
): Promise<Answer> {
  const calls: AnswerCall[] = [];
  let failure: unknown = route.failure;
  let notice: FallbackNotice | undefined;
  let announced = route.plan.models[0];
  let context: Context | undefined;
  let limits: ContextLimits | undefined;
  const outOfTime = (): boolean =>
    calls.length >= MAX_ANSWER_CALLS ||
    (calls.length > 0 && deps.now() - started >= FALLBACK_DEADLINE_MS);
  const { input } = route;

  for (const model of input ? route.plan.models : []) {
    if (!input || outOfTime()) break;
    let chat: ChatModel;
    let prompt: Context;
    try {
      chat = deps.models.adapter(model, 'chat');
      prompt = buildContext({ ...input, limits: chat.info });
    } catch (error) {
      // This model can't hold the prompt after all, or can't be called: the next may.
      failure = error;
      continue;
    }
    if (announced && model !== announced) {
      const change = { from: announced.id, reason: fallbackReason(failure) };
      notice ??= change;
      announce(sink, request.traceId, { to: model, ...change, failure });
    }
    announced = model;
    context = prompt;
    limits = chat.info;

    for (let tries = 1; ; tries += 1) {
      const call = await callModel(deps, modelCalls, model, chat, prompt, sink, signal);
      calls.push(call.call);
      if (call.call.error === undefined) {
        return { ...call.answer, calls, context, limits, failure: undefined, notice };
      }
      failure = call.call.error;
      // A word was written, or the user stopped it: the answer ends here.
      if (call.answer.text !== '' || signal.aborted) {
        return { ...call.answer, calls, context, limits, failure, notice };
      }
      if (tries > 1 || !retriesSameModel(failure) || outOfTime()) break;
      try {
        await (deps.wait ?? pause)(RETRY_DELAY_MS * (0.5 + (deps.random ?? Math.random)()), signal);
      } catch (error) {
        return { ...call.answer, calls, context, limits, failure: error, notice };
      }
    }
  }
  return {
    text: '',
    calls,
    context,
    limits,
    reported: undefined,
    firstTokenAt: undefined,
    failure: failure ?? new AppError('internal', INTERNAL_ERROR_MESSAGE),
    notice,
  };
}

/** One model call: its text streams to the user as it arrives. */
async function callModel(
  deps: TurnDeps,
  modelCalls: CallLog,
  model: ModelInfo,
  chat: ChatModel,
  context: Context,
  sink: EventSink,
  signal: AbortSignal,
): Promise<{
  call: AnswerCall;
  answer: Pick<Answer, 'text' | 'reported' | 'firstTokenAt' | 'cut'>;
}> {
  const startedAt = deps.now();
  const ticket = modelCalls.start(model, startedAt, {
    inputTokens: context.promptTokens,
    outputTokens: chat.info.outputTokens,
  });
  let text = '';
  let firstTokenAt: number | undefined;
  let reported: { input: number; output: number } | undefined;
  let finish: FinishReason | undefined;
  let error: unknown;
  try {
    const stream = chat.stream(
      { messages: context.messages, maxOutputTokens: chat.info.outputTokens },
      signal,
    );
    for await (const chunk of stream) {
      if (chunk.type === 'text') {
        firstTokenAt ??= deps.now();
        text += chunk.text;
        sink.send({ type: 'delta', text: chunk.text });
      } else if (chunk.type === 'usage') {
        reported = { input: chunk.inputTokens, output: chunk.outputTokens };
      } else if (chunk.type === 'finish') {
        finish = chunk.reason;
      }
    }
  } catch (caught) {
    error = caught;
  }
  const call: AnswerCall = { model, startedAt, endedAt: deps.now(), firstTokenAt, error };
  modelCalls.end(ticket, callResult(call), usedTokens(reported, context.promptTokens, text));
  const cut = error === undefined && text !== '' ? cutOffBy(finish) : undefined;
  return { call, answer: { text, reported, firstTokenAt, cut } };
}

/** The first model called, when a later call on another model wrote (or tried) the answer. */
function fallbackOrigin(calls: readonly AnswerCall[]): string | undefined {
  const first = calls[0];
  const last = calls.at(-1);
  return first && last && first.model.id !== last.model.id ? first.model.id : undefined;
}

// ── The prompt ──────────────────────────────────────────────────────────────────────────────
/**
 * Token counts when the provider reported none. A failed answer with no text is taken to have
 * used nothing: an outage must not count against the user's daily cap.
 */
function estimatedUsage(
  errored: boolean,
  context: Context | undefined,
  text: string,
): { input: number; output: number } {
  if (errored && text === '') return { input: 0, output: 0 };
  return { input: context?.promptTokens ?? 0, output: estimateTokens(text) };
}

/** Messages that belong in a prompt: questions, and answers that were written (fully or not). */
function usable(message: ThreadRow): message is ThreadRow & { role: 'user' | 'assistant' } {
  if (message.content.trim() === '') return false;
  if (message.role === 'user') return true;
  return message.role === 'assistant' && ['complete', 'cancelled'].includes(message.status);
}

/**
 * A message of the thread as the prompt holds it. A user message shows the images it sent that
 * were read, and names in its text any that weren't (shownImageIds leaves out older ones when
 * the prompt has no room for them).
 */
function withImages(
  message: ThreadRow & { role: 'user' | 'assistant' },
  images: ReadonlyMap<string, ChatImage> | undefined,
): ChatMessage {
  const sent = message.role === 'user' ? (message.images ?? []) : [];
  if (message.role === 'assistant' || sent.length === 0) {
    return { role: message.role, content: message.content };
  }
  const shown = sent.flatMap(({ id }) => {
    const image = images?.get(id);
    return image ? [image] : [];
  });
  const missing = sent.length - shown.length;
  const content =
    missing === 0 ? message.content : `${message.content}\n\n${imagesNotShown(missing)}`;
  return shown.length > 0 ? { role: 'user', content, images: shown } : { role: 'user', content };
}

/**
 * The thread as a prompt can hold it, oldest first: the messages after the summary's boundary
 * and the message being answered. Its images are the only ones worth reading for the prompt.
 */
export function promptThread(began: TurnContext): ThreadRow[] {
  const question = began.thread.at(-1);
  return [
    ...afterSummary(began, began.thread.slice(0, -1)).messages,
    ...(question ? [question] : []),
  ];
}

/** How many images a prompt's parts show. */
function imageCount(input: Omit<ContextInput, 'limits'> | undefined): number {
  if (!input) return 0;
  return input.history.reduce(
    (total, message) => total + (message.role === 'user' ? (message.images?.length ?? 0) : 0),
    input.images?.length ?? 0,
  );
}

/** The prompt's parts with no images: each is named in its message's text instead. */
function withoutImages(input: Omit<ContextInput, 'limits'>): Omit<ContextInput, 'limits'> {
  const named = (content: string, count: number) =>
    count === 0 ? content : `${content}\n\n${imagesNotShown(count)}`;
  return {
    ...input,
    history: input.history.map((message) =>
      message.role === 'user' && message.images
        ? { role: 'user', content: named(message.content, message.images.length) }
        : message,
    ),
    images: undefined,
  };
}

/** The thread's messages after the summary's boundary, when the boundary is on this thread. */
function afterSummary(began: TurnContext, thread: readonly ThreadRow[]) {
  const boundary =
    began.summary_through_id === null
      ? -1
      : thread.findIndex((message) => message.id === began.summary_through_id);
  return {
    summary: boundary >= 0 ? (began.summary ?? undefined) : undefined,
    messages: thread.slice(boundary + 1).filter(usable),
  };
}

/** The memories the answer may use, ranked (ARCHITECTURE §9); undefined when there are none. */
function memoryInput(deps: TurnDeps, began: TurnContext, now: Date): ContextInput['memories'] {
  if (began.preferences?.memory_enabled === false) return undefined;
  const ranked = rankMemories(began.memories, { now });
  return ranked.length === 0 ? undefined : { ranked, nonce: fenceNonce(deps) };
}

/** A fresh random string for a fence around untrusted text (SECURITY §4). */
function fenceNonce(deps: Pick<TurnDeps, 'nonce'>): string {
  return deps.nonce?.() ?? crypto.randomUUID().replaceAll('-', '');
}

/** With Docs on: the passages the answer may use, or why there are none. */
function documentInput(deps: TurnDeps): ContextInput['documents'] {
  const { documents } = deps;
  if (!documents) return undefined;
  return { outcome: documents.outcome, passages: documents.passages, nonce: fenceNonce(deps) };
}

/** How an answer uses the web: researched, or searched with its tools. */
type WebMode = 'research' | 'search';

/** How the answer uses the web, with somewhere to search: none without. */
function webModeOf(action: TurnAction, deps: Pick<TurnDeps, 'web'>): WebMode | undefined {
  if (deps.web === undefined) return undefined;
  if (action.research === true) return 'research';
  return action.web === true ? 'search' : undefined;
}

/** What a research run searches and reads with: each counted, as its budget charges them. */
function researchSetup(
  deps: TurnDeps,
  port: WebPort,
  calls: CallLog,
  caller: TurnCaller,
): ResearchSetup {
  const costs = researchCosts(port);
  return {
    web: countedWeb(port, costs),
    rerank: researchReranker(deps.reranker, calls, { traceId: caller.traceId, now: deps.now }),
    costs,
  };
}

/** The prompt's parts, before they are fitted to a model. */
function contextInput(
  began: TurnContext,
  now: Date,
  /** A fresh random string for the summary's fence. */
  nonce: string,
  memories: ContextInput['memories'],
  documents: ContextInput['documents'],
  /** How the answer uses the web: the prompt says what it can do. */
  web: WebMode | undefined,
  /** The images the prompt shows, by id. */
  images: ReadonlyMap<string, ChatImage> | undefined,
): Omit<ContextInput, 'limits'> {
  const question = began.thread.at(-1);
  if (question?.role !== 'user') {
    throw new Error('The thread must end with the message being answered');
  }
  const { summary, messages } = afterSummary(began, began.thread.slice(0, -1));
  const asked = withImages({ ...question, role: 'user' }, images);
  return {
    system: chatSystemPrompt({
      now,
      timeZone: began.timezone,
      style: began.preferences?.response_style,
      language: began.preferences?.preferred_language,
      memoryOff: began.preferences?.memory_enabled === false,
      web: web === 'search',
      research: web === 'research',
    }),
    instructions: began.preferences?.custom_instructions,
    summary: summary === undefined ? undefined : { text: summary, nonce },
    history: messages.map((message) => withImages(message, images)),
    message: asked.content,
    ...(asked.role === 'user' && asked.images && { images: asked.images }),
    ...(memories && { memories }),
    ...(documents && { documents }),
  };
}

/** The estimated size of a request made of these messages. */
function requestTokens(messages: readonly { readonly content: string }[]): number {
  return (
    messages.reduce((total, message) => total + estimateMessageTokens(message), 0) +
    REQUEST_OVERHEAD_TOKENS
  );
}

// ── Sources: citations checked after the answer (ARCHITECTURE §9) ───────────────────────────
interface AnswerSources {
  /** The answer without the citation marks that matched no passage. */
  readonly text: string;
  readonly citations: readonly (CitationToSave & { readonly passage: RankedPassage })[];
  readonly invented: readonly number[];
  /** What was checked, for the trust strip; absent when no text was written. */
  readonly checks?: readonly Check[] | undefined;
}

/**
 * Checks the answer's [n] marks against the passages it may cite, by their numbers: those that
 * match none go, the rest are checked against their passages.
 */
function answerSources(
  retrieval: { readonly outcome: RetrievalOutcome; readonly wordsOnly: boolean } | undefined,
  text: string,
  numbered: readonly NumberedPassage[],
): AnswerSources {
  const report = checkCitations(
    text,
    numbered.map(({ n, passage }) => ({
      n,
      title: passage.documentTitle,
      content: passage.content,
      headingPath: passage.headingPath,
      pageStart: passage.pageStart,
      pageEnd: passage.pageEnd,
      language: passage.language,
    })),
  );
  const byNumber = new Map(numbered.map(({ n, passage }) => [n, passage]));
  const citations = report.citations.flatMap((citation) => {
    const passage = byNumber.get(citation.n);
    if (!passage) return [];
    const source = passage.web ? { url: passage.web.url } : { chunkId: passage.chunkId };
    return [
      {
        n: citation.n,
        ...source,
        title: passage.documentTitle,
        quote: citation.quote,
        verified: citation.verified,
        passage,
      },
    ];
  });
  return {
    text: report.text,
    citations,
    invented: report.invented,
    ...(text !== '' && {
      checks: documentChecks({
        outcome: retrieval?.outcome,
        passages: numbered.map(({ passage }) => passage),
        report,
        wordsOnly: retrieval?.wordsOnly === true,
      }),
    }),
  };
}

function citationEvent(citation: CitationToSave & { readonly passage: RankedPassage }): Citation {
  const { passage } = citation;
  if (passage.web) {
    return {
      n: citation.n,
      sourceType: 'web',
      title: citation.title,
      url: passage.web.url,
      snippet: citation.quote,
      verified: citation.verified,
    };
  }
  return {
    n: citation.n,
    sourceType: 'chunk',
    title: citation.title,
    documentId: passage.documentId,
    ...(passage.pageStart !== null && { page: passage.pageStart }),
    passage: passage.ordinal,
    snippet: citation.quote,
    verified: citation.verified,
  };
}

// ── Side tasks: titles and summaries ────────────────────────────────────────────────────────
/** The models for a side task, cheapest first (ARCHITECTURE §7). */
function routeSide(
  deps: TurnDeps,
  request: TurnCaller,
  began: TurnContext,
  demand: { promptTokens: number; minimumPromptTokens: number },
  privateContext = false,
): RoutePlan {
  return routeModels(
    { purpose: 'side', text: '', ...demand, privateContext },
    routeContext(deps, request, began),
    deps.models.models,
  );
}

/**
 * Runs a side task on the first model of its route, then on the next if that one fails.
 * Returns the whole text, or throws the last failure.
 */
async function sideTask(
  deps: TurnDeps,
  plan: RoutePlan,
  calls: CallLog,
  purpose: SideCall['purpose'],
  task: {
    readonly messages: (model: ChatModel) => ChatMessage[];
    readonly maxOutputTokens: (model: ChatModel) => number;
  },
  signal: AbortSignal,
): Promise<string> {
  let failure: unknown = new AppError('provider_unavailable', 'No model can do this now.');
  for (const entry of plan.models.slice(0, SIDE_TASK_MODELS)) {
    if (signal.aborted) break;
    let model: ChatModel;
    try {
      model = deps.models.adapter(entry, 'side');
    } catch (error) {
      failure = error;
      continue;
    }
    const request = {
      messages: task.messages(model),
      maxOutputTokens: task.maxOutputTokens(model),
    };
    const promptTokens = requestTokens(request.messages);
    const startedAt = deps.now();
    const ticket = calls.start(entry, startedAt, {
      inputTokens: promptTokens,
      outputTokens: request.maxOutputTokens,
    });
    let firstTokenAt: number | undefined;
    let text = '';
    let reported: { input: number; output: number } | undefined;
    let error: unknown;
    try {
      for await (const chunk of model.stream(request, signal)) {
        if (chunk.type === 'usage') {
          reported = { input: chunk.inputTokens, output: chunk.outputTokens };
        } else if (chunk.type === 'text') {
          firstTokenAt ??= deps.now();
          text += chunk.text;
        }
      }
    } catch (caught) {
      error = caught;
    }
    const call: AnswerCall = { model: entry, startedAt, endedAt: deps.now(), firstTokenAt, error };
    const used = usedTokens(reported, promptTokens, text);
    calls.end(ticket, callResult(call), used);
    calls.side.push({
      purpose,
      provider: entry.provider,
      model: entry.id,
      ...used,
      latencyMs: call.endedAt - startedAt,
      outcome: error === undefined ? 'ok' : outcomeOf(timedOut(error, signal)),
    });
    if (error === undefined) return text;
    failure = error;
  }
  throw failure;
}

/** A side task's call cut off by its time limit counts as a timeout, not as stopped. */
function timedOut(error: unknown, signal: AbortSignal): unknown {
  const reason: unknown = signal.reason;
  return isChatModelError(error) &&
    error.code === 'cancelled' &&
    reason instanceof DOMException &&
    reason.name === 'TimeoutError'
    ? new ChatModelError('timeout', 'The side task ran out of time')
    : error;
}

/** Records what the title and summary calls cost. A failure only loses that record. */
async function recordSideCalls(
  deps: TurnDeps,
  request: TurnCaller,
  sideCalls: readonly SideCall[],
): Promise<void> {
  if (sideCalls.length === 0) return;
  try {
    await deps.system.recordUsage(request.userId, request.traceId, sideCalls);
  } catch (error) {
    log('warn', 'usage_not_recorded', { traceId: request.traceId, error: serializeError(error) });
  }
}

/**
 * Names a new conversation after its first message with a topic: none while it holds only
 * greetings, so "hi" costs no call and the title says what the chat is about. Undefined if that
 * fails or loses a race.
 */
async function nameConversation(
  deps: TurnDeps,
  request: TurnCaller,
  began: TurnContext,
  calls: CallLog,
): Promise<string | undefined> {
  const source = titleSource(
    began.thread.filter((message) => message.role === 'user').map((message) => message.content),
  );
  if (source === undefined) return undefined;
  try {
    const messages = titleRequest(source, fenceNonce(deps));
    const tokens = requestTokens(messages);
    const raw = await sideTask(
      deps,
      routeSide(deps, request, began, { promptTokens: tokens, minimumPromptTokens: tokens }),
      calls,
      'title',
      { messages: () => messages, maxOutputTokens: () => TITLE_OUTPUT_TOKENS },
      AbortSignal.timeout(TITLE_TIMEOUT_MS),
    );
    const title = cleanTitle(raw);
    if (title === undefined) return undefined;
    return (await deps.turns.setTitleIfEmpty(request.conversationId, title)) ? title : undefined;
  } catch (error) {
    log('warn', 'title_failed', { traceId: request.traceId, ...failureFields(error) });
    return undefined;
  }
}

/**
 * Folds older turns into the rolling summary when the history has grown past half the budget
 * of the model that answered (ARCHITECTURE §8). Runs after the answer; a failure only means the
 * summary waits for the next turn.
 */
async function updateSummary(
  deps: TurnDeps,
  request: TurnCaller,
  began: TurnContext,
  answer: string,
  answeredBy: ContextLimits,
  calls: CallLog,
  privateHistory: boolean,
): Promise<void> {
  const thread: ThreadRow[] = [
    ...began.thread,
    {
      id: began.assistant_message_id,
      parent_id: began.user_message_id,
      role: 'assistant',
      content: answer,
      status: 'complete',
    },
  ];
  const { summary, messages } = afterSummary(began, thread);
  const budget = promptBudget(answeredBy);
  const plan = planSummary(messages, budget);
  if (!plan) return;

  const summaryTokens = Math.floor(budget * SUMMARY_MAX_SHARE);
  const promptTokens = requestTokens(plan.fold) + estimateTokens(summary ?? '');
  try {
    const raw = await sideTask(
      deps,
      // A history written from the user's memories or documents is private context too.
      routeSide(
        deps,
        request,
        began,
        {
          promptTokens,
          minimumPromptTokens: Math.min(promptTokens, SUMMARY_MINIMUM_PROMPT_TOKENS),
        },
        privateHistory,
      ),
      calls,
      'summary',
      {
        messages: (side) =>
          summaryRequest({
            previous: summary,
            fold: plan.fold,
            summaryTokens,
            maxPromptTokens: promptBudget(side.info),
            nonce: fenceNonce(deps),
          }),
        maxOutputTokens: (side) => side.info.outputTokens,
      },
      AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
    );
    const text = cleanSummary(raw, summaryTokens);
    if (text === '') return;
    const tokens = estimateTokens(text);
    await deps.system.saveSummary(request.userId, request.conversationId, {
      text,
      throughId: plan.throughId,
      tokens,
    });
    log('info', 'summary_saved', {
      traceId: request.traceId,
      folded: plan.fold.length,
      tokens,
    });
  } catch (error) {
    log('warn', 'summary_failed', { traceId: request.traceId, ...failureFields(error) });
  }
}

// ── Remembering (ARCHITECTURE §9) ───────────────────────────────────────────────────────────
/**
 * After a new message, saves what's worth remembering from it. A quick look comes first, so
 * most turns make no model call. Then the cheapest capable model, never one that may train on
 * prompts (its prompt holds saved memories), proposes memories; the memory policy screens them,
 * and they are embedded and saved. A failure only means nothing new is remembered.
 */
async function rememberTurn(
  deps: TurnDeps,
  request: TurnCaller,
  began: TurnContext,
  calls: CallLog,
): Promise<void> {
  const { embedder } = deps;
  const question = began.thread.at(-1);
  const preferences = began.preferences;
  if (!embedder || question?.role !== 'user') return;
  if (preferences?.memory_enabled === false || preferences?.memory_auto_extract === false) return;
  const signal = memorySignal(question.content);
  if (signal === null) return;

  const { traceId } = request;
  // The saved memories most like the message, so the model can update one instead of
  // repeating it.
  const known = began.memories.slice(0, 8).map(({ id, kind, content }) => ({ id, kind, content }));
  try {
    const messages = memoryExtractionRequest({
      message: question.content,
      known,
      nonce: fenceNonce(deps),
      now: new Date(deps.now()),
    });
    const tokens = requestTokens(messages);
    const reply = await sideTask(
      deps,
      routeSide(deps, request, began, { promptTokens: tokens, minimumPromptTokens: tokens }, true),
      calls,
      'memory_extract',
      { messages: () => messages, maxOutputTokens: () => MEMORY_OUTPUT_TOKENS },
      AbortSignal.timeout(MEMORY_TIMEOUT_MS),
    );
    const extraction = parseMemoryExtraction(reply, known);
    if (extraction.unreadable) {
      log('warn', 'memory_reply_unreadable', { traceId, signal });
      return;
    }
    if (extraction.operations.length === 0) {
      log('info', 'memories_none', { traceId, signal, refused: extraction.refused });
      return;
    }

    const startedAt = deps.now();
    const embedded = await embedder.embed(
      extraction.operations.map((operation) => operation.memory.content),
      'document',
      AbortSignal.timeout(EMBEDDING_TIMEOUT_MS * 2),
    );
    calls.side.push({
      purpose: 'embed',
      provider: embedder.provider,
      model: embedder.id,
      inputTokens: embedded.tokens,
      outputTokens: 0,
      latencyMs: deps.now() - startedAt,
      outcome: 'ok',
    });
    const saved = await deps.system.saveMemories(
      request.userId,
      { conversationId: request.conversationId, messageId: began.user_message_id },
      embedder.id,
      extraction.operations.map((operation, index) => ({
        action: operation.action,
        targetId: operation.action === 'update' ? operation.targetId : undefined,
        ...operation.memory,
        vector: embedded.vectors[index] ?? [],
      })),
      MEMORY_POLICY.duplicateSimilarity,
    );
    log('info', 'memories_saved', { traceId, signal, ...saved, screened: extraction.refused });
  } catch (error) {
    log('warn', 'memory_failed', { traceId, signal, ...failureFields(error) });
  }
}

// ── Waiting, and failures ───────────────────────────────────────────────────────────────────
/** The promise's value if it settles within `ms`, else undefined (it keeps running). */
export async function settleWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let stopTimer = (): void => undefined;
  const timeout = new Promise<undefined>((resolve) => {
    const timer = setTimeout(() => {
      resolve(undefined);
    }, ms);
    stopTimer = () => {
      clearTimeout(timer);
    };
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    stopTimer();
  }
}
