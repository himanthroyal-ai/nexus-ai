import {
  AppError,
  buildContext,
  chatSystemPrompt,
  cleanTitle,
  clip,
  estimateTokens,
  INTERNAL_ERROR_MESSAGE,
  isAppError,
  isChatModelError,
  modelId,
  planSummary,
  promptBudget,
  SUMMARY_MAX_SHARE,
  summaryRequest,
  titleRequest,
  type ChatMessage,
  type ChatModel,
  type Context,
} from '@nexus/core';
import type { StreamEvent } from '@nexus/shared';
import type { SystemRepo, TurnRecord } from '../db/system-repo';
import type { ThreadRow, TurnContext, TurnRepo } from '../db/turn-repo';
import { log, serializeError } from '../log';
import type { ChatModels } from '../providers';
import type { EventSink } from './events';

export type TurnAction =
  | { readonly kind: 'send'; readonly content: string; readonly parentId: string | null }
  | { readonly kind: 'regenerate'; readonly assistantId: string };

/** What the Worker hands the TurnRunner: the verified caller and what they asked for. */
export interface TurnRequest {
  readonly conversationId: string;
  readonly userId: string;
  readonly accessToken: string;
  readonly traceId: string;
  readonly action: TurnAction;
}

export interface TurnDeps {
  readonly models: ChatModels;
  readonly turns: TurnRepo;
  readonly system: Pick<SystemRepo, 'finalizeTurn' | 'saveSummary'>;
  /** The time in milliseconds. */
  readonly now: () => number;
}

export type TurnStatus = 'complete' | 'cancelled' | 'error';

export interface TurnResult {
  readonly status: TurnStatus;
  /** Work for after the answer: updating the rolling summary. */
  readonly followUp: Promise<void> | undefined;
}

const TITLE_OUTPUT_TOKENS = 256;
const TITLE_TIMEOUT_MS = 15_000;
/** How long the end of a turn waits for its title, which started with the answer. */
const TITLE_WAIT_MS = 3_000;
const SUMMARY_TIMEOUT_MS = 30_000;

/**
 * Runs one turn after begin_turn (or begin_regenerate) saved its messages: builds the context,
 * streams the answer with one write per network read (ADR-015), saves it, and ends the stream
 * with `usage`, any `error`, and `done`. A first answer also names the conversation.
 * Aborting `signal` stops the answer; what was written is saved as `cancelled`.
 */
export async function runTurn(
  deps: TurnDeps,
  request: TurnRequest,
  began: TurnContext,
  sink: EventSink,
  signal: AbortSignal,
): Promise<TurnResult> {
  const started = deps.now();
  const { chat } = deps.models;
  sink.send({
    type: 'meta',
    conversationId: request.conversationId,
    userMessageId: began.user_message_id,
    assistantMessageId: began.assistant_message_id,
    model: { id: modelId(chat.info), provider: chat.info.provider },
    traceId: request.traceId,
  });

  // Naming runs beside the answer, so the title is usually ready when the answer is.
  const naming = began.title === '' ? nameConversation(deps, request, began) : undefined;

  let text = '';
  let firstTokenAt: number | undefined;
  let reported: { input: number; output: number } | undefined;
  let context: Context | undefined;
  let failure: unknown;
  try {
    context = contextFor(began, chat, new Date(started));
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
  } catch (error) {
    failure = error;
  }

  const status: TurnStatus =
    failure === undefined ? 'complete' : signal.aborted ? 'cancelled' : 'error';
  const userError = status === 'error' ? toUserError(failure) : undefined;
  if (userError) logFailure(request.traceId, failure);

  const totalMs = deps.now() - started;
  const usage = reported ?? estimatedUsage(status, context, text);

  // Save before saying "done", so a reload shows exactly what the stream showed.
  let saved = false;
  try {
    const result = await deps.system.finalizeTurn(request.userId, began.assistant_message_id, {
      content: text,
      status,
      provider: chat.info.provider,
      model: modelId(chat.info),
      inputTokens: usage.input,
      outputTokens: usage.output,
      latencyMs: totalMs,
      traceId: request.traceId,
      outcome: outcomeOf(status, failure),
      errorCode: userError?.code,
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
  if (title !== undefined) events.push({ type: 'title', title });
  events.push({
    type: 'usage',
    inputTokens: usage.input,
    outputTokens: usage.output,
    firstTokenMs: (firstTokenAt ?? deps.now()) - started,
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
    model: modelId(chat.info),
    estimatedPromptTokens: context?.promptTokens,
    inputTokens: usage.input,
    outputTokens: usage.output,
    providerReportedUsage: reported !== undefined,
    historyOmitted: context?.omitted,
    firstTokenMs: firstTokenAt === undefined ? undefined : firstTokenAt - started,
    totalMs,
  });

  return {
    status: finalStatus,
    followUp: finalStatus === 'complete' ? updateSummary(deps, request, began, text) : undefined,
  };
}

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

function contextFor(began: TurnContext, chat: ChatModel, now: Date): Context {
  const question = began.thread.at(-1);
  if (question?.role !== 'user') {
    throw new Error('The thread must end with the message being answered');
  }
  const { summary, messages } = afterSummary(began, began.thread.slice(0, -1));
  return buildContext({
    limits: chat.info,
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
  });
}

/** Names a new conversation after its first message; undefined if that fails or loses a race. */
async function nameConversation(
  deps: TurnDeps,
  request: TurnRequest,
  began: TurnContext,
): Promise<string | undefined> {
  const first = began.thread.find((message) => message.role === 'user');
  if (!first) return undefined;
  try {
    const raw = await complete(
      deps.models.side,
      titleRequest(first.content),
      TITLE_OUTPUT_TOKENS,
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
 * (ARCHITECTURE §8). Runs after the answer; a failure only means the summary waits for the next
 * turn.
 */
async function updateSummary(
  deps: TurnDeps,
  request: TurnRequest,
  began: TurnContext,
  answer: string,
): Promise<void> {
  const { chat, side } = deps.models;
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
  const budget = promptBudget(chat.info);
  const plan = planSummary(messages, budget);
  if (!plan) return;

  const summaryTokens = Math.floor(budget * SUMMARY_MAX_SHARE);
  try {
    const raw = await complete(
      side,
      summaryRequest({
        previous: summary,
        fold: plan.fold,
        summaryTokens,
        maxPromptTokens: promptBudget(side.info),
      }),
      side.info.outputTokens,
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

/** The whole text of a side task's answer. */
async function complete(
  model: ChatModel,
  messages: ChatMessage[],
  maxOutputTokens: number,
  signal: AbortSignal,
): Promise<string> {
  let text = '';
  for await (const chunk of model.stream({ messages, maxOutputTokens }, signal)) {
    if (chunk.type === 'text') text += chunk.text;
  }
  return text;
}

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

function outcomeOf(status: TurnStatus, failure: unknown): TurnRecord['outcome'] {
  if (status !== 'error') return 'ok';
  if (isChatModelError(failure) && failure.code === 'rate_limited') return 'rate_limited';
  if (isChatModelError(failure) && failure.code === 'timeout') return 'timeout';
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
  const expected = isAppError(failure) && failure.status < 500;
  log(providers || expected ? 'warn' : 'error', 'answer_failed', {
    traceId,
    ...failureFields(failure),
  });
}
