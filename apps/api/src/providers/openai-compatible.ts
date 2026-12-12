import {
  ChatModelError,
  type ChatChunk,
  type ChatModel,
  type ChatRequest,
  type FinishReason,
} from '@nexus/core';
import { createSseParser } from '@nexus/shared';
import { z } from 'zod';

/** The body field that limits the answer's length. */
export type MaxTokensField = 'max_completion_tokens' | 'max_tokens';

/** Settings for any model that streams OpenAI-style chat completion chunks. */
export interface ChatCompletionsSettings {
  /** Provider id, as in `model_providers.id`. */
  readonly provider: string;
  readonly model: string;
  /** See ChatModelInfo. */
  readonly contextTokens: number;
  readonly outputTokens: number;
  /** Provider-specific body fields, e.g. Groq's `include_reasoning`. They never override ours. */
  readonly extraBody?: Readonly<Record<string, unknown>>;
  /**
   * Where the answer limit goes. OpenAI's own field, `max_completion_tokens`, is the default;
   * Gemini and Ollama document only the older `max_tokens`.
   */
  readonly maxTokensFields?: readonly MaxTokensField[];
  /** How long to wait for the stream to open (and for an error body). */
  readonly connectTimeoutMs?: number;
  /** How long to wait for each next piece of the stream. */
  readonly idleTimeoutMs?: number;
}

/**
 * Opens one streamed completion: sends `body`, and resolves to the stream's bytes or rejects,
 * with a ChatModelError when the provider said why. Aborting `signal` must end both.
 */
export type OpenChatStream = (
  body: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
) => Promise<ReadableStream<Uint8Array>>;

/** What a provider's HTTP adapter may be given besides the registry entry and its key. */
export interface HttpAdapterOptions {
  /** Tokens reserved for each answer; the registry's answerTokens unless given. */
  readonly outputTokens?: number;
  /** Replaced in tests. */
  readonly fetch?: typeof fetch;
}

/** Settings for a streaming model behind an OpenAI-compatible `/chat/completions` API. */
export interface OpenAiCompatibleSettings extends ChatCompletionsSettings {
  /** e.g. `https://api.groq.com/openai/v1`, without a trailing slash. */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Replaced in tests. */
  readonly fetch?: typeof fetch;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

const UsageSchema = z
  .object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  })
  .nullish()
  // Usage is bookkeeping: a malformed one is dropped instead of failing the answer.
  .catch(null);

const ChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        // Only `content` is read, so reasoning text, if a provider sends any, stays hidden.
        delta: z.object({ content: z.string().nullish() }).nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  // Workers AI's older chunk shape: the text in `response`.
  response: z.string().nullish(),
  // Where OpenAI puts usage (with stream_options.include_usage), and where Groq does.
  usage: UsageSchema,
  x_groq: z.object({ usage: UsageSchema }).nullish().catch(null),
});

const ErrorBodySchema = z.object({
  error: z.object({
    type: z.string().nullish(),
    code: z.union([z.string(), z.number()]).nullish(),
    // Google's APIs name the error in `status` (e.g. RESOURCE_EXHAUSTED) and say how long to
    // wait in a RetryInfo detail.
    status: z.string().nullish(),
    details: z.array(z.unknown()).nullish().catch(null),
  }),
});

const RetryInfoSchema = z.object({
  '@type': z.string().endsWith('google.rpc.RetryInfo'),
  retryDelay: z.string().regex(/^\d+(\.\d+)?s$/),
});

const FINISH_REASONS: Readonly<Record<string, FinishReason>> = {
  stop: 'stop',
  length: 'length',
  content_filter: 'content_filter',
};

export function openAiCompatibleModel(settings: OpenAiCompatibleSettings): ChatModel {
  const doFetch = settings.fetch ?? fetch;
  return chatCompletionsModel(settings, async (body, signal) => {
    const response = await doFetch(`${settings.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${settings.apiKey}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw await statusError(response);
    if (!response.body) throw new ChatModelError('bad_response', 'The response had no body');
    return response.body;
  });
}

/**
 * A model that streams OpenAI-style chat completion chunks, however `open` reaches it: the
 * timeouts, cancelling, and reading of the stream are the same for every provider.
 */
export function chatCompletionsModel(
  settings: ChatCompletionsSettings,
  open: OpenChatStream,
): ChatModel {
  const connectTimeoutMs = settings.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = settings.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

  return {
    info: {
      provider: settings.provider,
      model: settings.model,
      contextTokens: settings.contextTokens,
      outputTokens: settings.outputTokens,
    },

    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatChunk> {
      if (signal.aborted) throw cancelled();

      // One controller ends the upstream request: the caller's abort, a timer, or the
      // `finally` below, which also runs when the consumer stops reading early.
      const upstream = new AbortController();
      const onCallerAbort = (): void => {
        upstream.abort();
      };
      signal.addEventListener('abort', onCallerAbort, { once: true });

      // A timer runs only while we wait for the provider, never while the consumer is busy.
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const startTimer = (ms: number): void => {
        timer = setTimeout(() => {
          timedOut = true;
          upstream.abort();
        }, ms);
      };
      const stopTimer = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      };
      const failure = (error: unknown): ChatModelError => {
        if (signal.aborted) return cancelled(error);
        if (timedOut) return new ChatModelError('timeout', 'The provider did not answer in time');
        if (error instanceof ChatModelError) return error;
        return new ChatModelError('unavailable', 'The connection to the provider failed', {
          cause: error,
        });
      };

      try {
        let body: ReadableStream<Uint8Array>;
        startTimer(connectTimeoutMs);
        try {
          body = await open(requestBody(settings, request), upstream.signal);
        } catch (error) {
          throw failure(error);
        } finally {
          stopTimer();
        }

        const payloads: string[] = [];
        const parser = createSseParser((message) => {
          payloads.push(message.data);
        });
        const reader = body.pipeThrough(new TextDecoderStream()).getReader();
        // Fetch errors the body when its request is aborted; this also ends a read on a body
        // that ignores the abort, so a stop or a timeout can never leave the stream hanging.
        upstream.signal.addEventListener(
          'abort',
          () => {
            void reader.cancel().catch(() => undefined);
          },
          { once: true },
        );
        let finished = false;
        let sawDone = false;

        while (!sawDone) {
          let read: ReadableStreamReadResult<string>;
          startTimer(idleTimeoutMs);
          try {
            read = await reader.read();
          } catch (error) {
            throw failure(error);
          } finally {
            stopTimer();
          }
          if (read.done) break;
          parser.push(read.value);

          // Everything from one network read leaves as one text chunk (ADR-015).
          let text = '';
          const others: ChatChunk[] = [];
          for (const data of payloads.splice(0)) {
            if (data === '[DONE]') {
              sawDone = true;
              break;
            }
            for (const chunk of decodeChunk(data)) {
              if (chunk.type === 'text') {
                text += chunk.text;
              } else {
                if (chunk.type === 'finish') finished = true;
                others.push(chunk);
              }
            }
          }
          if (text !== '') yield { type: 'text', text };
          yield* others;
        }

        // A provider that leaves out `[DONE]` has still finished once it sent a finish reason.
        // A read can also end because of a stop or a timeout (see the abort listener above).
        if (!sawDone && !finished) {
          throw failure(
            new ChatModelError('unavailable', 'The stream ended before the answer did'),
          );
        }
      } finally {
        stopTimer();
        signal.removeEventListener('abort', onCallerAbort);
        upstream.abort();
      }
    },
  };
}

function requestBody(
  settings: ChatCompletionsSettings,
  request: ChatRequest,
): Record<string, unknown> {
  const limitFields = settings.maxTokensFields ?? ['max_completion_tokens'];
  return {
    ...settings.extraBody,
    model: settings.model,
    // Only role and content: Groq rejects `name`, and nothing else is needed.
    messages: request.messages.map(({ role, content }) => ({ role, content })),
    stream: true,
    stream_options: { include_usage: true },
    ...Object.fromEntries(limitFields.map((field) => [field, request.maxOutputTokens])),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
  };
}

/** Decodes one `data:` payload of the stream into chunks: text first, then the rest. */
function decodeChunk(data: string): ChatChunk[] {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch (error) {
    throw new ChatModelError('bad_response', 'The provider sent a chunk that is not JSON', {
      cause: error,
    });
  }
  const streamError = ErrorBodySchema.safeParse(payload);
  if (streamError.success) {
    throw new ChatModelError('unavailable', 'The provider reported an error mid-stream', {
      providerCode: providerCode(streamError.data),
    });
  }
  const parsed = ChunkSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ChatModelError('bad_response', 'The provider sent a chunk of an unknown shape', {
      cause: parsed.error,
    });
  }

  const chunks: ChatChunk[] = [];
  if (parsed.data.response) chunks.push({ type: 'text', text: parsed.data.response });
  for (const choice of parsed.data.choices ?? []) {
    if (choice.delta?.content) chunks.push({ type: 'text', text: choice.delta.content });
    if (choice.finish_reason) {
      chunks.push({ type: 'finish', reason: FINISH_REASONS[choice.finish_reason] ?? 'other' });
    }
  }
  const usage = parsed.data.usage ?? parsed.data.x_groq?.usage;
  if (usage) {
    chunks.push({
      type: 'usage',
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens,
    });
  }
  return chunks;
}

function cancelled(cause?: unknown): ChatModelError {
  return new ChatModelError('cancelled', 'The request was cancelled', { cause });
}

type ErrorBody = z.infer<typeof ErrorBodySchema>;

/**
 * The provider's own name for an error: a code word if it sent one (Groq's
 * `rate_limit_exceeded`), else Google's status, the error type, or a numeric code.
 */
function providerCode(body: ErrorBody): string | undefined {
  const { code, status, type } = body.error;
  const value = (typeof code === 'string' ? code : undefined) ?? status ?? type ?? code;
  return value === null || value === undefined ? undefined : String(value);
}

/** How long Google's RetryInfo detail asks us to wait. */
function retryInfoMs(body: ErrorBody): number | undefined {
  for (const detail of body.error.details ?? []) {
    const parsed = RetryInfoSchema.safeParse(detail);
    if (parsed.success) return Math.ceil(Number.parseFloat(parsed.data.retryDelay) * 1000);
  }
  return undefined;
}

/** The error body, when it is readable JSON. Google's OpenAI endpoint wraps it in a list. */
async function errorBody(response: Response): Promise<ErrorBody | undefined> {
  try {
    const json: unknown = JSON.parse(await response.text());
    const parsed = ErrorBodySchema.safeParse(Array.isArray(json) ? json[0] : json);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function statusError(response: Response): Promise<ChatModelError> {
  const { status } = response;
  const body = await errorBody(response);
  const options = { status, providerCode: body ? providerCode(body) : undefined };
  if (status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    const fromHeader =
      Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : undefined;
    return new ChatModelError('rate_limited', 'The provider is rate-limiting us', {
      ...options,
      retryAfterMs: fromHeader ?? (body ? retryInfoMs(body) : undefined),
    });
  }
  if (status === 401 || status === 403) {
    return new ChatModelError('unauthorized', 'The provider refused our API key', options);
  }
  // 413 includes Groq's "request too large for your tokens-per-minute limit": waiting won't help.
  if (status === 400 || status === 404 || status === 413 || status === 422) {
    return new ChatModelError('invalid_request', 'The provider refused the request', options);
  }
  return new ChatModelError('unavailable', `The provider answered ${String(status)}`, options);
}
