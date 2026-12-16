import { ChatModelError, requestTokenLimit, type ChatModel, type ModelInfo } from '@nexus/core';
import { chatCompletionsModel } from './openai-compatible';

/**
 * The part of the Worker's `AI` binding the adapter uses: one streamed run. Tests pass a fake.
 * Workers AI runs on Cloudflare only, so without a Cloudflare login the binding is switched off
 * (WORKERS_AI=off, see scripts/wrangler-dev.mjs).
 */
export interface WorkersAiBinding {
  run(
    model: string,
    inputs: Readonly<Record<string, unknown>>,
    options: { readonly signal: AbortSignal },
  ): Promise<unknown>;
}

/**
 * How each model is asked to think. gpt-oss always reasons, so it reasons briefly; Gemma 4
 * answers chat well without thinking, which saves the neurons that thinking would use.
 */
const THINKING: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'gpt-oss-120b': { reasoning_effort: 'low' },
  'gpt-oss-20b': { reasoning_effort: 'low' },
  'gemma-4-26b-a4b': { chat_template_kwargs: { enable_thinking: false } },
};

/**
 * The models that write OpenAI's harmony format. Asked for each chunk's token ids, Workers AI
 * shows which channel each piece of text is on, so their preambles stay out of the answer (see
 * hidePreambles).
 */
const HARMONY: ReadonlySet<string> = new Set(['gpt-oss-120b', 'gpt-oss-20b']);

export interface WorkersAiOptions {
  /** Tokens reserved for each answer; the registry's answerTokens unless given. */
  readonly outputTokens?: number;
  /** Replaced in tests, like the time limits. */
  readonly now?: () => number;
  readonly connectTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

/**
 * A Workers AI model, through the binding, free on the Workers Free plan: 10,000 neurons a day
 * for the whole account (FREE_TIER_MATRIX §2.3). It takes OpenAI's chat format and streams
 * OpenAI-style chunks; reasoning text arrives apart from the answer and stays hidden, and so do
 * gpt-oss's preambles, by their token ids.
 */
export function workersAiModel(
  entry: ModelInfo,
  ai: WorkersAiBinding,
  options: WorkersAiOptions = {},
): ChatModel {
  const now = options.now ?? Date.now;
  if (entry.provider !== 'workers-ai') {
    throw new Error(`${entry.id} is not a Workers AI model`);
  }
  const harmony = HARMONY.has(entry.family);
  return chatCompletionsModel(
    {
      provider: entry.provider,
      model: entry.model,
      contextTokens: requestTokenLimit(entry),
      outputTokens: options.outputTokens ?? entry.answerTokens,
      extraBody: { ...THINKING[entry.family], ...(harmony ? { return_token_ids: true } : {}) },
      hidePreambles: harmony,
      // The model pages disagree on which field each model reads, and the binding takes both.
      // Without either, gpt-oss stops at 256 tokens.
      maxTokensFields: ['max_completion_tokens', 'max_tokens'],
      connectTimeoutMs: options.connectTimeoutMs,
      idleTimeoutMs: options.idleTimeoutMs,
    },
    async (body, signal) => {
      let result: unknown;
      try {
        result = await ai.run(entry.model, body, { signal });
      } catch (error) {
        throw workersAiError(error, now());
      }
      if (!(result instanceof ReadableStream)) {
        throw new ChatModelError('bad_response', 'Workers AI did not return a stream');
      }
      return result as ReadableStream<Uint8Array>;
    },
  );
}

/**
 * Maps a failed run to our codes. Workers AI puts its error code in the message
 * (developers.cloudflare.com/workers-ai/platform/errors).
 */
export function workersAiError(error: unknown, now: number): ChatModelError {
  if (error instanceof ChatModelError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const providerCode = /\b([345]\d{3})\b/.exec(message)?.[1];
  const options = { providerCode, cause: error };
  switch (providerCode) {
    case '3036':
    case '4006':
      // The account's free neurons are used up until midnight UTC; nothing is billed. The
      // documentation lists 3036; the binding answers 4006 ("you have used up your daily free
      // allocation of 10,000 neurons", seen on 2026-12-15).
      return new ChatModelError('rate_limited', 'Workers AI’s free daily allowance is used up', {
        ...options,
        retryAfterMs: untilMidnightUtc(now),
      });
    case '3040':
      return new ChatModelError('unavailable', 'Workers AI is out of capacity for now', options);
    case '3007':
      return new ChatModelError('timeout', 'Workers AI did not answer in time', options);
    case '3006':
    case '5007':
    case '3042':
    case '5028':
      // Too large, or a model that doesn't exist or was retired: the registry needs a look.
      return new ChatModelError('invalid_request', 'Workers AI refused the request', options);
    case '3023':
    case '5018':
    case '3041':
    case '5035':
      // The account may not use this model, e.g. one that needs the paid plan.
      return new ChatModelError('unauthorized', 'Workers AI refused this account', options);
    default:
      return new ChatModelError('unavailable', 'The call to Workers AI failed', options);
  }
}

/** Milliseconds from `now` to the next midnight UTC, when Workers AI's allowance resets. */
function untilMidnightUtc(now: number): number {
  const midnight = new Date(now);
  midnight.setUTCHours(24, 0, 0, 0);
  return midnight.getTime() - now;
}
