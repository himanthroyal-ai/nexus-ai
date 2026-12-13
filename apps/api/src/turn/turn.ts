import {
  AppError,
  buildContext,
  ChatModelError,
  chatSystemPrompt,
  checkCitations,
  cleanTitle,
  clip,
  contextDemand,
  documentChecks,
  estimateMessageTokens,
  estimateTokens,
  INTERNAL_ERROR_MESSAGE,
  isAppError,
  isChatModelError,
  MEMORY_POLICY,
  memoryExtractionRequest,
  memorySignal,
  MESSAGE_TOO_LONG,
  parseMemoryExtraction,
  planSummary,
  promptBudget,
  rankMemories,
  REQUEST_OVERHEAD_TOKENS,
  routeModels,
  SUMMARY_MAX_SHARE,
  summaryRequest,
  titleRequest,
  type CallResult,
  type ChatMessage,
  type ChatModel,
  type ContextInput,
  type ContextLimits,
  type Context,
  type EmbeddingModel,
  type Exclusion,
  type ModelInfo,
  type ModelQuota,
  type RankedPassage,
  type Reservation,
  type RouteContext,
  type RoutePlan,
  type Settlement,
  type TokenCount,
} from '@nexus/core';
import type {
  Check,
  Citation,
  DocumentScope,
  FallbackNotice,
  FallbackReason,
  StreamEvent,
} from '@nexus/shared';
import type { CitationToSave, FailedCall, SideCall, SystemRepo } from '../db/system-repo';
import type { ThreadRow, TurnContext, TurnRepo } from '../db/turn-repo';
import { log, serializeError } from '../log';
import type { ModelCatalog } from '../providers';
import { EMBEDDING_TIMEOUT_MS } from '../providers/embeddings';
import type { CallReport, HealthSnapshot } from '../routing/health';
import type { Retrieval } from './documents';
import type { EventSink } from './events';
import type { QueryEmbedding } from './memory';

/** What the user asked for. `documents`: Docs on, answer from these documents. */
export type TurnAction =
  | {
      readonly kind: 'send';
      readonly content: string;
      readonly parentId: string | null;
      readonly documents?: DocumentScope | undefined;
    }
  | {
      readonly kind: 'regenerate';
      readonly assistantId: string;
      readonly documents?: DocumentScope | undefined;
    };

/** What the Worker hands the TurnRunner: the verified caller and what they asked for. */
export interface TurnRequest {
  readonly conversationId: string;
  readonly userId: string;
  readonly accessToken: string;
  readonly traceId: string;
  readonly action: TurnAction;
  /** Where the request came from: Cloudflare's `request.cf.country` (ADR-016). */
  readonly country?: string | undefined;
}

export interface TurnDeps {
  /** The models this deployment can call. */
  readonly models: ModelCatalog;
  /** Model health and limits as the turn began: what the router knows (ARCHITECTURE §7). */
  readonly health: HealthSnapshot;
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
    'finalizeTurn' | 'saveSummary' | 'recordUsage' | 'saveMemories'
  >;
  /** Embeds new memories; absent when embeddings are unavailable (ARCHITECTURE §12). */
  readonly embedder?: EmbeddingModel | undefined;
  /** The message's embedding, made before the turn began, which found its memories. */
  readonly queryEmbedding?: QueryEmbedding | undefined;
  /** With Docs on: what searching the user's documents found for the message. */
  readonly documents?: Retrieval | undefined;
  /** A random string for the fences around untrusted text (tests fix it). */
  readonly nonce?: () => string;
  /** The time in milliseconds. */
  readonly now: () => number;
  /** Waits before a retry; rejects with a `cancelled` error when `signal` aborts. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** A number from 0 up to 1, for the retry's jitter. */
  readonly random?: () => number;
}

export type TurnStatus = 'complete' | 'cancelled' | 'error';

export interface TurnResult {
  readonly status: TurnStatus;
  /** Work for after the answer: reporting model health, and updating the rolling summary. */
  readonly followUp: Promise<void>;
}

/** The most calls one answer makes: a retry and two fallbacks (ARCHITECTURE §5.1). */
export const MAX_ANSWER_CALLS = 4;
/** No call for an answer starts this long after the turn began: the user has waited enough. */
export const FALLBACK_DEADLINE_MS = 45_000;
/** A model that failed is tried again after half to one and a half times this. */
export const RETRY_DELAY_MS = 500;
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

/**
 * Runs one turn after begin_turn (or begin_regenerate) saved its messages. The router orders
 * the models (ARCHITECTURE §7); the answer streams from the first that works, with one write
 * per network read (ADR-015). A model that fails before its first word is tried once more, or
 * replaced by the next, and a `fallback` event says so. After the first word, a failure ends
 * the answer with an honest error. The answer is saved, and the stream ends with `usage`, any
 * `error`, and `done`. A first answer also names the conversation. Aborting `signal` stops the
 * answer; what was written is saved as `cancelled`.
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
  const route = routeAnswer(deps, request, began, new Date(started));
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

  // Naming runs beside the answer, so the title is usually ready when the answer is.
  const naming = began.title === '' ? nameConversation(deps, request, began, calls) : undefined;

  const answer = await writeAnswer(deps, request, route, calls, sink, signal, started);
  const { failure, text } = answer;
  const last = answer.calls.at(-1);

  const status: TurnStatus =
    failure === undefined ? 'complete' : signal.aborted ? 'cancelled' : 'error';
  const userError = status === 'error' ? toUserError(failure) : undefined;
  if (userError) logFailure(request.traceId, failure);

  const totalMs = deps.now() - started;
  const usage = answer.reported ?? estimatedUsage(status, answer.context, text);
  const fallbackFrom = fallbackOrigin(answer.calls);
  // The memories in the prompt of the model that wrote the answer, if it wrote any.
  const usedMemories = text === '' ? [] : (answer.context?.memories ?? []);
  // With Docs on: the answer without invented citations, what it cites, and what was checked.
  const sourced = deps.documents && answerSources(deps.documents, answer);
  const finalText = sourced?.text ?? text;
  const passages = text === '' ? [] : (answer.context?.passages ?? []);
  // The answer was written from the user's memories or documents (ADR-016).
  const privateContext = usedMemories.length > 0 || passages.length > 0;
  if (passages.some((passage) => passage.flagged)) {
    // A security event (SECURITY §6.4): the passage went in marked, and only as data.
    log('warn', 'flagged_passage_used', {
      traceId: request.traceId,
      flagged: passages.filter((passage) => passage.flagged).length,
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
      fallbackNotice: pinNotice ?? answer.notice,
      failedCalls: answer.calls.slice(0, -1).map(failedCall),
      errorCode: userError?.code,
      memoryIds: usedMemories.map((memory) => memory.id),
      citations: sourced?.citations,
      checks: sourced?.checks,
      privateContext,
    });
    saved = result === 'saved';
    // Only a turn that began later closes an open answer, and turns here run one at a time.
    if (!saved) log('warn', 'turn_already_closed', { traceId: request.traceId });
  } catch (error) {
    log('error', 'turn_not_saved', { traceId: request.traceId, error: serializeError(error) });
  }

  const title = naming ? await settleWithin(naming, TITLE_WAIT_MS) : undefined;
  const finalStatus: TurnStatus = saved ? status : 'error';
  const shownError = saved
    ? userError
    : new AppError('internal', 'The answer could not be saved. Please try again.');
  const events: StreamEvent[] = [];
  if (finalText !== text) events.push({ type: 'revised', content: finalText });
  if (saved && sourced && sourced.citations.length > 0) {
    events.push({ type: 'citations', citations: sourced.citations.map(citationEvent) });
  }
  if (saved && sourced?.checks) events.push({ type: 'checks', checks: [...sourced.checks] });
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
    firstTokenMs: (answer.firstTokenAt ?? deps.now()) - started,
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
    kind: request.action.kind,
    status: finalStatus,
    model: last?.model.id,
    task: route.plan.task,
    calls: answer.calls.length,
    fallbackFrom,
    memories: usedMemories.length,
    documents: deps.documents?.outcome,
    passages: passages.length,
    cited: sourced?.citations.length,
    verified: sourced?.citations.filter((citation) => citation.verified).length,
    invented: sourced?.invented,
    estimatedPromptTokens: answer.context?.promptTokens,
    inputTokens: usage.input,
    outputTokens: usage.output,
    providerReportedUsage: answer.reported !== undefined,
    historyOmitted: answer.context?.omitted,
    firstTokenMs: answer.firstTokenAt === undefined ? undefined : answer.firstTokenAt - started,
    totalMs,
  });

  // Off the user's path: the answer's report, then the title's and the summary's, what's
  // worth remembering from a new message, and what all those cost.
  const followUp = (async () => {
    await calls.flush();
    if (naming) await naming;
    if (finalStatus === 'complete' && answer.limits) {
      const privateHistory = began.private_context || privateContext;
      await updateSummary(deps, request, began, finalText, answer.limits, calls, privateHistory);
    }
    if (saved && finalStatus !== 'error' && request.action.kind === 'send') {
      await rememberTurn(deps, request, began, calls);
    }
    await Promise.all([calls.flush(), recordSideCalls(deps, request, calls.side)]);
  })();
  return { status: finalStatus, followUp };
}

// ── Choosing the models (ARCHITECTURE §7) ───────────────────────────────────────────────────
function modelRef(model: ModelInfo): { id: string; provider: string } {
  return { id: model.id, provider: model.provider };
}

/** The user's choice: the conversation's model, else their default. `auto` means none. */
function pinnedModel(began: TurnContext): string | undefined {
  const chosen = began.model_preference ?? began.preferences?.default_model ?? 'auto';
  return chosen === 'auto' ? undefined : chosen;
}

function routeContext(deps: TurnDeps, request: TurnRequest, began: TurnContext): RouteContext {
  return {
    available: deps.models.available,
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
}

/** The models to try for the answer, best first, and the prompt to send them. */
function routeAnswer(
  deps: TurnDeps,
  request: TurnRequest,
  began: TurnContext,
  now: Date,
): AnswerRoute {
  let input: Omit<ContextInput, 'limits'>;
  try {
    input = contextInput(began, now, memoryInput(deps, began, now), documentInput(deps));
  } catch (error) {
    return { plan: { task: 'chat', models: [], excluded: [] }, input: undefined, failure: error };
  }
  const demand = contextDemand(input);
  const plan = routeModels(
    {
      purpose: 'chat',
      text: input.message,
      promptTokens: demand.promptTokens,
      minimumPromptTokens: demand.minimumPromptTokens,
      // A prompt with memories or passages from documents never goes to a provider that may
      // train on it, nor does one whose history was written from them (ADR-016).
      privateContext:
        input.memories !== undefined ||
        (input.documents?.passages.length ?? 0) > 0 ||
        began.private_context,
      pinned: pinnedModel(began),
    },
    routeContext(deps, request, began),
    deps.models.models,
  );
  return {
    plan,
    input,
    failure:
      plan.models.length === 0 ? noModelError(plan, deps.health.quota, deps.now()) : undefined,
  };
}

/** Why no model could take the turn, in words the user can act on. */
function noModelError(
  plan: RoutePlan,
  quota: ReadonlyMap<string, ModelQuota>,
  now: number,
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
/** One call to a model for the answer. */
interface AnswerCall {
  readonly model: ModelInfo;
  readonly startedAt: number;
  readonly endedAt: number;
  /** When its first text arrived. */
  readonly firstTokenAt: number | undefined;
  /** Why it failed; undefined when it completed. */
  readonly error: unknown;
}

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
  request: TurnRequest,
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
  answer: Pick<Answer, 'text' | 'reported' | 'firstTokenAt'>;
}> {
  const startedAt = deps.now();
  const ticket = modelCalls.start(model, startedAt, {
    inputTokens: context.promptTokens,
    outputTokens: chat.info.outputTokens,
  });
  let text = '';
  let firstTokenAt: number | undefined;
  let reported: { input: number; output: number } | undefined;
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
      }
    }
  } catch (caught) {
    error = caught;
  }
  const call: AnswerCall = { model, startedAt, endedAt: deps.now(), firstTokenAt, error };
  modelCalls.end(ticket, callResult(call), usedTokens(reported, context.promptTokens, text));
  return { call, answer: { text, reported, firstTokenAt } };
}

/**
 * What a call used: what the provider reported, else an estimate. A call that wrote nothing is
 * taken to have used nothing: a refused or failed request costs no tokens.
 */
function usedTokens(
  reported: { input: number; output: number } | undefined,
  promptTokens: number,
  text: string,
): TokenCount {
  if (reported) return { inputTokens: reported.input, outputTokens: reported.output };
  if (text === '') return { inputTokens: 0, outputTokens: 0 };
  return { inputTokens: promptTokens, outputTokens: estimateTokens(text) };
}

/** An outage or an unreadable reply may pass; a limit, a timeout or a refusal won't soon. */
function retriesSameModel(error: unknown): boolean {
  return isChatModelError(error) && (error.code === 'unavailable' || error.code === 'bad_response');
}

/** Tells the user another model writes the answer, and logs why. */
function announce(
  sink: EventSink,
  traceId: string,
  change: { to: ModelInfo; from: string; reason: FallbackReason; failure?: unknown },
): void {
  sink.send({
    type: 'fallback',
    model: modelRef(change.to),
    from: change.from,
    reason: change.reason,
  });
  log('warn', 'model_fallback', {
    traceId,
    from: change.from,
    to: change.to.id,
    reason: change.reason,
    ...(change.failure === undefined ? {} : failureFields(change.failure)),
  });
}

/** Why a model was passed over before any call, as the user is told. */
function exclusionReason(pin: { readonly reason: Exclusion | 'unknown' }): FallbackReason {
  switch (pin.reason) {
    case 'exhausted':
    case 'minute_tokens':
      return 'rate_limited';
    case 'too_small':
      return 'too_long';
    case 'missing_capability':
      return 'unsupported';
    case 'no_consent':
    case 'region':
    case 'private_context':
      return pin.reason;
    case 'not_configured':
    case 'disabled':
    case 'breaker_open':
    case 'unknown':
      return 'unavailable';
  }
}

/** Why a model's call failed, as the user is told. */
function fallbackReason(error: unknown): FallbackReason {
  if (isChatModelError(error)) {
    if (error.code === 'rate_limited') return 'rate_limited';
    if (error.code === 'timeout') return 'timeout';
    if (error.code === 'invalid_request' && error.status === 413) return 'too_long';
    return 'unavailable';
  }
  if (isAppError(error) && error.code === 'payload_too_large') return 'too_long';
  return 'unavailable';
}

/** The first model called, when a later call on another model wrote (or tried) the answer. */
function fallbackOrigin(calls: readonly AnswerCall[]): string | undefined {
  const first = calls[0];
  const last = calls.at(-1);
  return first && last && first.model.id !== last.model.id ? first.model.id : undefined;
}

function failedCall(call: AnswerCall): FailedCall {
  return {
    provider: call.model.provider,
    model: call.model.id,
    outcome: outcomeOf(call.error),
    latencyMs: call.endedAt - call.startedAt,
  };
}

// ── What the calls say of each model's health ───────────────────────────────────────────────
/**
 * What a call says of its model's health. A request the provider refused as invalid says
 * nothing of it, and neither does a call the user stopped before its first word.
 */
function callResult(call: AnswerCall): CallResult | undefined {
  const { error } = call;
  const firstTokenMs =
    call.firstTokenAt === undefined ? undefined : call.firstTokenAt - call.startedAt;
  const ok: CallResult = { model: call.model.id, outcome: 'ok', at: call.endedAt, firstTokenMs };
  if (error === undefined) return ok;
  if (!isChatModelError(error))
    return { model: call.model.id, outcome: 'failed', at: call.endedAt };
  switch (error.code) {
    case 'cancelled':
      return call.firstTokenAt === undefined ? undefined : ok;
    case 'invalid_request':
      return undefined;
    case 'rate_limited':
      return {
        model: call.model.id,
        outcome: 'rate_limited',
        at: call.endedAt,
        retryAfterMs: error.retryAfterMs,
      };
    case 'unavailable':
    case 'timeout':
    case 'bad_response':
    case 'unauthorized':
      return { model: call.model.id, outcome: 'failed', at: call.endedAt };
  }
}

/** A model call as the coordinator knows it: what it reserved, and whether that was recorded. */
interface CallTicket {
  readonly reservation: Reservation;
  readonly recorded: Promise<boolean>;
}

/**
 * The turn's model calls, for the ModelCoordinator (ARCHITECTURE §7): each reserves what it may
 * use as it starts, so other turns' routes count it; how each ended is reported in batches.
 */
interface CallLog {
  /** The calls for a title or a summary, for model_usage (the answer's go with finalize_turn). */
  readonly side: SideCall[];
  /** Reserves what a call may use: its prompt, and its whole answer reserve. */
  start(model: ModelInfo, at: number, estimate: TokenCount): CallTicket;
  /** Records how a call ended: what it says of the model's health, and what it used. */
  end(ticket: CallTicket, result: CallResult | undefined, used: TokenCount): void;
  /** Reports the calls that ended since the last report. Never fails. */
  flush(): Promise<void>;
}

function callLog(deps: Pick<TurnDeps, 'reserveCall' | 'reportCalls'>, traceId: string): CallLog {
  let started = 0;
  let results: CallResult[] = [];
  let ended: { ticket: CallTicket; used: TokenCount }[] = [];
  return {
    side: [],
    start(model, at, estimate) {
      const reservation: Reservation = {
        id: `${traceId}:${String(started)}`,
        model: model.id,
        at,
        ...estimate,
      };
      started += 1;
      return { reservation, recorded: deps.reserveCall(reservation).catch(() => false) };
    },
    end(ticket, result, used) {
      if (result) results.push(result);
      ended.push({ ticket, used });
    },
    async flush() {
      const calls = results;
      const settling = ended;
      results = [];
      ended = [];
      if (calls.length === 0 && settling.length === 0) return;
      // Each reservation has been answered before its settlement is sent, so it arrives first.
      const settlements = await Promise.all(
        settling.map(async ({ ticket, used }): Promise<Settlement> => {
          const { reservation } = ticket;
          return {
            ...reservation,
            ...used,
            ...((await ticket.recorded) && {
              reserved: {
                inputTokens: reservation.inputTokens,
                outputTokens: reservation.outputTokens,
              },
            }),
          };
        }),
      );
      try {
        await deps.reportCalls({ calls, settlements });
      } catch {
        // The store logs its own failures; a lost report only delays a breaker.
      }
    },
  };
}

/** Waits `ms`, unless `signal` aborts first. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stopped = () => new ChatModelError('cancelled', 'The turn was stopped');
    if (signal.aborted) {
      reject(stopped());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(stopped());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// ── The prompt ──────────────────────────────────────────────────────────────────────────────
/**
 * Token counts when the provider reported none. A failed answer with no text is taken to have
 * used nothing: an outage must not count against the user's daily cap.
 */
function estimatedUsage(
  status: TurnStatus,
  context: Context | undefined,
  text: string,
): { input: number; output: number } {
  if (status === 'error' && text === '') return { input: 0, output: 0 };
  return { input: context?.promptTokens ?? 0, output: estimateTokens(text) };
}

/** Messages that belong in a prompt: questions, and answers that were written (fully or not). */
function usable(message: ThreadRow): message is ThreadRow & { role: 'user' | 'assistant' } {
  if (message.content.trim() === '') return false;
  if (message.role === 'user') return true;
  return message.role === 'assistant' && ['complete', 'cancelled'].includes(message.status);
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

/** The prompt's parts, before they are fitted to a model. */
function contextInput(
  began: TurnContext,
  now: Date,
  memories: ContextInput['memories'],
  documents: ContextInput['documents'],
): Omit<ContextInput, 'limits'> {
  const question = began.thread.at(-1);
  if (question?.role !== 'user') {
    throw new Error('The thread must end with the message being answered');
  }
  const { summary, messages } = afterSummary(began, began.thread.slice(0, -1));
  return {
    system: chatSystemPrompt({
      now,
      timeZone: began.timezone,
      style: began.preferences?.response_style,
      language: began.preferences?.preferred_language,
    }),
    instructions: began.preferences?.custom_instructions,
    summary,
    history: messages.map(({ role, content }): ChatMessage => ({ role, content })),
    message: question.content,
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
 * Checks the answer's [n] marks against the passages its prompt held, numbered as there: those
 * that match none go, the rest are checked against their passages.
 */
function answerSources(retrieval: Retrieval, answer: Answer): AnswerSources {
  const passages = answer.context?.passages ?? [];
  const report = checkCitations(
    answer.text,
    passages.map((passage, index) => ({
      n: index + 1,
      title: passage.documentTitle,
      content: passage.content,
      headingPath: passage.headingPath,
      pageStart: passage.pageStart,
      pageEnd: passage.pageEnd,
    })),
  );
  const citations = report.citations.flatMap((citation) => {
    const passage = passages[citation.n - 1];
    return passage
      ? [
          {
            n: citation.n,
            chunkId: passage.chunkId,
            title: passage.documentTitle,
            quote: citation.quote,
            verified: citation.verified,
            passage,
          },
        ]
      : [];
  });
  return {
    text: report.text,
    citations,
    invented: report.invented,
    ...(answer.text !== '' && {
      checks: documentChecks({
        outcome: retrieval.outcome,
        passages,
        report,
        wordsOnly: retrieval.wordsOnly === true,
      }),
    }),
  };
}

function citationEvent(citation: CitationToSave & { readonly passage: RankedPassage }): Citation {
  const { passage } = citation;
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
  request: TurnRequest,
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
  request: TurnRequest,
  sideCalls: readonly SideCall[],
): Promise<void> {
  if (sideCalls.length === 0) return;
  try {
    await deps.system.recordUsage(request.userId, request.traceId, sideCalls);
  } catch (error) {
    log('warn', 'usage_not_recorded', { traceId: request.traceId, error: serializeError(error) });
  }
}

/** Names a new conversation after its first message; undefined if that fails or loses a race. */
async function nameConversation(
  deps: TurnDeps,
  request: TurnRequest,
  began: TurnContext,
  calls: CallLog,
): Promise<string | undefined> {
  const first = began.thread.find((message) => message.role === 'user');
  if (!first) return undefined;
  try {
    const messages = titleRequest(first.content);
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
  request: TurnRequest,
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
          }),
        maxOutputTokens: (side) => side.info.outputTokens,
      },
      AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
    );
    const text = clip(raw.trim(), summaryTokens, 'end');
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
  request: TurnRequest,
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

/** What the user is told when an answer fails. Provider wording never reaches them. */
export function toUserError(error: unknown): AppError {
  if (isAppError(error)) return error;
  if (!isChatModelError(error)) return new AppError('internal', INTERNAL_ERROR_MESSAGE);
  switch (error.code) {
    case 'rate_limited': {
      const seconds =
        error.retryAfterMs === undefined ? undefined : Math.ceil(error.retryAfterMs / 1000);
      return new AppError(
        'provider_unavailable',
        seconds !== undefined && seconds <= 120
          ? `The free AI model is busy. Try again in ${String(seconds)} ${seconds === 1 ? 'second' : 'seconds'}.`
          : 'The free AI model is busy right now. Try again in a minute.',
      );
    }
    case 'timeout':
      return new AppError(
        'provider_unavailable',
        'The AI model took too long to answer. Try again.',
      );
    case 'invalid_request':
      return error.status === 413
        ? new AppError(
            'payload_too_large',
            'This message and the conversation before it are too long for the free model. ' +
              'Try a shorter message, or start a new conversation.',
          )
        : new AppError('internal', 'The AI model could not answer this request.', {
            retryable: true,
          });
    case 'unauthorized':
      return new AppError('provider_unavailable', 'The AI model is not set up correctly.', {
        retryable: false,
      });
    case 'cancelled':
    case 'unavailable':
    case 'bad_response':
      return new AppError(
        'provider_unavailable',
        'The AI model is unavailable right now. Try again in a moment.',
      );
  }
}

/** How a failed call is recorded (model_usage.outcome). */
function outcomeOf(error: unknown): FailedCall['outcome'] {
  if (isChatModelError(error) && error.code === 'rate_limited') return 'rate_limited';
  if (isChatModelError(error) && error.code === 'timeout') return 'timeout';
  return 'error';
}

/**
 * Log fields for a failure. A model error is described by its code and the provider's status
 * and code only: its cause can quote the provider's output.
 */
function failureFields(error: unknown): Record<string, unknown> {
  if (isChatModelError(error)) {
    return {
      code: error.code,
      status: error.status,
      providerCode: error.providerCode,
      retryAfterMs: error.retryAfterMs,
    };
  }
  return { error: serializeError(error) };
}

function logFailure(traceId: string, failure: unknown): void {
  // Outages and limits are the provider's; anything else is ours to fix.
  const providers =
    isChatModelError(failure) &&
    ['rate_limited', 'unavailable', 'timeout', 'bad_response'].includes(failure.code);
  // So is finding no model to call: every one was failing or out of its free allowance.
  const expected =
    isAppError(failure) && (failure.status < 500 || failure.code === 'provider_unavailable');
  log(providers || expected ? 'warn' : 'error', 'answer_failed', {
    traceId,
    ...failureFields(failure),
  });
}
