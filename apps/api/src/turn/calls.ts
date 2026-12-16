import {
  AgentError,
  AppError,
  ChatModelError,
  estimateTokens,
  INTERNAL_ERROR_MESSAGE,
  isAppError,
  isChatModelError,
  type CallResult,
  type Exclusion,
  type FinishReason,
  type ModelInfo,
  type Reservation,
  type Settlement,
  type TokenCount,
} from '@nexus/core';
import type { Check, FallbackReason } from '@nexus/shared';
import type { FailedCall, SideCall } from '../db/system-repo';
import { log, serializeError } from '../log';
import type { CallReport } from '../routing/health';
import type { EventSink } from './events';

/**
 * Why a model stopped before its answer was done: it reached the longest answer it may write,
 * or its provider's content filter stopped it.
 */
export type CutOff = 'length' | 'content_filter';

/** Whether a call's finish says its text stops short. */
export function cutOffBy(finish: FinishReason | undefined): CutOff | undefined {
  return finish === 'length' || finish === 'content_filter' ? finish : undefined;
}

const CUT_OFF_LABELS: Readonly<Record<CutOff, string>> = {
  length: 'Cut off at the longest answer the model may write: ask it to go on',
  content_filter: 'Stopped by the AI provider’s content filter: the answer may be incomplete',
};

/**
 * The trust strip's line for an answer that stops short (Phase 12), saved with it: the model
 * ended the stream as if done, so the answer would otherwise read as whole.
 */
export function cutOffChecks(cut: CutOff | undefined): Check[] {
  return cut === undefined ? [] : [{ id: 'cut_off', label: CUT_OFF_LABELS[cut], status: 'warn' }];
}

/*
 * Calls to the models for an answer, shared by the plain answer and an agent run's replies:
 * the limits on retries and fallbacks, what each call says of its model's health, how the
 * coordinator learns of them, and what the user is told when one fails.
 */

/** The most calls one answer makes: a retry and two fallbacks (ARCHITECTURE §5.1). */
export const MAX_ANSWER_CALLS = 4;
/** No call for an answer starts this long after the turn began: the user has waited enough. */
export const FALLBACK_DEADLINE_MS = 45_000;
/** A model that failed is tried again after half to one and a half times this. */
export const RETRY_DELAY_MS = 500;

export function modelRef(model: ModelInfo): { id: string; provider: string } {
  return { id: model.id, provider: model.provider };
}

/** One call to a model for the answer. */
export interface AnswerCall {
  readonly model: ModelInfo;
  readonly startedAt: number;
  readonly endedAt: number;
  /** When its first text arrived. */
  readonly firstTokenAt: number | undefined;
  /** Why it failed; undefined when it completed. */
  readonly error: unknown;
}

/**
 * What a call used: what the provider reported, else an estimate. A call that wrote nothing is
 * taken to have used nothing: a refused or failed request costs no tokens.
 */
export function usedTokens(
  reported: { input: number; output: number } | undefined,
  promptTokens: number,
  text: string,
): TokenCount {
  if (reported) return { inputTokens: reported.input, outputTokens: reported.output };
  if (text === '') return { inputTokens: 0, outputTokens: 0 };
  return { inputTokens: promptTokens, outputTokens: estimateTokens(text) };
}

/** An outage or an unreadable reply may pass; a limit, a timeout or a refusal won't soon. */
export function retriesSameModel(error: unknown): boolean {
  return isChatModelError(error) && (error.code === 'unavailable' || error.code === 'bad_response');
}

/** Tells the user another model writes the answer, and logs why. */
export function announce(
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
export function exclusionReason(pin: { readonly reason: Exclusion | 'unknown' }): FallbackReason {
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
export function fallbackReason(error: unknown): FallbackReason {
  if (isChatModelError(error)) {
    if (error.code === 'rate_limited') return 'rate_limited';
    if (error.code === 'timeout') return 'timeout';
    if (error.code === 'invalid_request' && error.status === 413) return 'too_long';
    return 'unavailable';
  }
  if (isAppError(error) && error.code === 'payload_too_large') return 'too_long';
  return 'unavailable';
}

export function failedCall(call: AnswerCall): FailedCall {
  return {
    provider: call.model.provider,
    model: call.model.id,
    outcome: outcomeOf(call.error),
    latencyMs: call.endedAt - call.startedAt,
  };
}

/**
 * What a call says of its model's health. A request the provider refused as invalid says
 * nothing of it, and neither does a call the user stopped before its first word.
 */
export function callResult(call: AnswerCall): CallResult | undefined {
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
export interface CallTicket {
  readonly reservation: Reservation;
  readonly recorded: Promise<boolean>;
}

/**
 * The turn's model calls, for the ModelCoordinator (ARCHITECTURE §7): each reserves what it may
 * use as it starts, so other turns' routes count it; how each ended is reported in batches.
 */
export interface CallLog {
  /** The calls for a title or a summary, for model_usage (the answer's go with finalize_turn). */
  readonly side: SideCall[];
  /** Reserves what a call may use: its prompt, and its whole answer reserve. */
  start(model: ModelInfo, at: number, estimate: TokenCount): CallTicket;
  /** Records how a call ended: what it says of the model's health, and what it used. */
  end(ticket: CallTicket, result: CallResult | undefined, used: TokenCount): void;
  /** Reports the calls that ended since the last report. Never fails. */
  flush(): Promise<void>;
}

/** What the call log reports to: the ModelCoordinator, through the turn's deps. */
export interface CallReporter {
  readonly reserveCall: (reservation: Reservation) => Promise<boolean>;
  readonly reportCalls: (report: CallReport) => Promise<void>;
}

export function callLog(deps: CallReporter, traceId: string): CallLog {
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
export function pause(ms: number, signal: AbortSignal): Promise<void> {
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

/** What the user is told when an answer fails. Provider wording never reaches them. */
export function toUserError(error: unknown): AppError {
  if (isAppError(error)) return error;
  if (error instanceof AgentError) {
    return error.code === 'empty_answer'
      ? new AppError('provider_unavailable', 'The AI model gave an empty answer. Try again.')
      : new AppError(
          'internal',
          'This task needs more than the server can give one request. Try a simpler request.',
          { retryable: false },
        );
  }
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
export function outcomeOf(error: unknown): FailedCall['outcome'] {
  if (isChatModelError(error) && error.code === 'rate_limited') return 'rate_limited';
  if (isChatModelError(error) && error.code === 'timeout') return 'timeout';
  return 'error';
}

/**
 * Log fields for a failure. A model error is described by its code and the provider's status
 * and code only: its cause can quote the provider's output.
 */
export function failureFields(error: unknown): Record<string, unknown> {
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

export function logFailure(traceId: string, failure: unknown): void {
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
