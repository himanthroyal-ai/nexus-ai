import {
  ChatModelError,
  type ChatChunk,
  type ChatMessage,
  type ChatModel,
  type ChatRequest,
  type FinishReason,
  type ToolCall,
  type ToolChoice,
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
  /**
   * The model writes OpenAI's harmony format (gpt-oss), and each chunk brings its token ids
   * (`token_ids`, which Workers AI sends when asked with `return_token_ids`). Text the ids put on
   * the commentary channel is a preamble, which vLLM streams as if it were the answer: with tools
   * off, gpt-oss wrote notes there ("We have limited data… So answer with 1913 citing [1].")
   * that reached the user glued to its answer, 4 times in 12 (live, 2026-12-14). It is left out.
   * Without ids, all the text is the answer.
   */
  readonly hidePreambles?: boolean;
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

/**
 * A piece of a tool call, as OpenAI streams it: the first piece of each call brings its `index`,
 * `id` and name, and the ones after it more of the arguments' text.
 */
const ToolCallDeltaSchema = z.object({
  index: z.number().int().nonnegative().nullish(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});

/** A whole tool call in Workers AI's older shape, whose arguments may be an object. */
const WholeToolCallSchema = z.object({
  id: z.string().nullish(),
  name: z.string(),
  arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).nullish(),
});

const ChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        // Only `content` and `tool_calls` are read, so reasoning text, if a provider sends any,
        // stays hidden.
        delta: z
          .object({
            content: z.string().nullish(),
            tool_calls: z.array(ToolCallDeltaSchema).nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
        // The chunk's tokens, when asked for (see hidePreambles). Malformed ones are dropped.
        token_ids: z.array(z.number().int()).nullish().catch(null),
      }),
    )
    .nullish(),
  // Workers AI's older chunk shape: the text in `response`, and whole calls in `tool_calls`.
  response: z.string().nullish(),
  tool_calls: z.array(WholeToolCallSchema).nullish(),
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
  tool_calls: 'tool_calls',
};

/**
 * Harmony's control tokens, by id: the same in every gpt-oss model (its o200k_harmony encoding).
 * A message is `<|start|>assistant<|channel|>NAME<|message|>TEXT<|end|>`: the answer is on the
 * `final` channel, reasoning on `analysis`, and tool calls and preambles on `commentary`. vLLM
 * sends each control token in a chunk of its own, with no text (live, 2026-12-14).
 */
const HARMONY_START = 200_006;
const HARMONY_CHANNEL = 200_005;
/** The first token of the channel name `commentary`. */
const HARMONY_COMMENTARY = 12_606;

/** Follows a harmony reply's messages by their token ids, to know which channel its text is on. */
class HarmonyChannel {
  #naming = false;
  #channel: number | undefined;

  read(ids: readonly number[]): void {
    for (const id of ids) {
      if (id === HARMONY_CHANNEL) {
        this.#naming = true;
      } else if (this.#naming) {
        this.#channel = id;
        this.#naming = false;
      } else if (id === HARMONY_START) {
        this.#channel = undefined;
      }
    }
  }

  /** Text now is a preamble: on the commentary channel, before a tool call or instead of one. */
  get inPreamble(): boolean {
    return this.#channel === HARMONY_COMMENTARY;
  }
}

/** A piece of a tool call, from either shape. `whole` when the provider sent the whole call. */
interface CallPiece {
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: string;
  readonly whole?: boolean;
}

/** What one `data:` payload holds: chunks for the consumer, and pieces of tool calls. */
type Decoded = ChatChunk | { readonly type: 'call_piece'; readonly piece: CallPiece };

/**
 * Gathers the pieces of the tool calls in one answer. A piece with an `index` belongs to that
 * call. Without one (some providers leave it out), a piece starts a new call when it is whole or
 * brings a new id or a second name, and otherwise adds to the call before it.
 */
class ToolCallPieces {
  readonly #calls: { id: string; name: string; arguments: string }[] = [];
  readonly #byIndex = new Map<number, number>();

  get pending(): boolean {
    return this.#calls.length > 0;
  }

  add(piece: CallPiece): void {
    const last = this.#calls.at(-1);
    let call: { id: string; name: string; arguments: string } | undefined;
    if (piece.index !== undefined) {
      const at = this.#byIndex.get(piece.index);
      call = at === undefined ? undefined : this.#calls[at];
      if (call === undefined) {
        call = { id: '', name: '', arguments: '' };
        this.#byIndex.set(piece.index, this.#calls.push(call) - 1);
      }
    } else {
      const startsAnother =
        last === undefined ||
        piece.whole === true ||
        (piece.id !== undefined && piece.id !== last.id) ||
        (piece.id === undefined && piece.name !== undefined && last.name !== '');
      call = startsAnother ? undefined : last;
      if (call === undefined) {
        call = { id: '', name: '', arguments: '' };
        this.#calls.push(call);
      }
    }
    if (piece.id !== undefined && call.id === '') call.id = piece.id;
    if (piece.name !== undefined && call.name === '') call.name = piece.name;
    if (piece.arguments !== undefined) call.arguments += piece.arguments;
  }

  /**
   * The calls gathered so far, which are then forgotten. A call without an id gets one from its
   * place, since its result must name it; one without arguments gets an empty object.
   */
  take(): ToolCall[] {
    const calls = this.#calls.splice(0).map((call, n) => ({
      id: call.id === '' ? `call_${String(n)}` : call.id,
      name: call.name,
      arguments: call.arguments === '' ? '{}' : call.arguments,
    }));
    this.#byIndex.clear();
    return calls;
  }
}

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
        const calls = new ToolCallPieces();
        const channel = settings.hidePreambles === true ? new HarmonyChannel() : undefined;
        const takeCalls = (): ChatChunk[] =>
          calls.take().map((call) => ({ type: 'tool_call', call }));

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
            for (const chunk of decodeChunk(data, channel)) {
              if (chunk.type === 'text') {
                text += chunk.text;
              } else if (chunk.type === 'call_piece') {
                calls.add(chunk.piece);
              } else if (chunk.type === 'finish') {
                finished = true;
                // Whole calls go before the finish, which then says they are what the model
                // wants, whatever word the provider used (some say `stop`). A call cut short
                // keeps `length`: its arguments are unfinished.
                const taken = takeCalls();
                others.push(...taken);
                const calledTools = taken.length > 0 && chunk.reason !== 'length';
                others.push(calledTools ? { type: 'finish', reason: 'tool_calls' } : chunk);
              } else {
                others.push(chunk);
              }
            }
          }
          if (text !== '') yield { type: 'text', text };
          yield* others;
        }

        // Calls of a provider that sent `[DONE]` without a finish reason.
        if (calls.pending) {
          yield* takeCalls();
          if (!finished) {
            finished = true;
            yield { type: 'finish', reason: 'tool_calls' };
          }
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
  // `none` leaves the tools out of the request. Told not to call them, Groq's gpt-oss fails the
  // answer (tool_use_failed), Workers AI's calls them anyway and Gemma writes a call as text
  // (live checks, 2026-12-13); with no tools on offer, each of them answers in words.
  const tools = request.toolChoice === 'none' ? [] : (request.tools ?? []);
  return {
    ...settings.extraBody,
    model: settings.model,
    messages: request.messages.map(wireMessage),
    stream: true,
    stream_options: { include_usage: true },
    ...Object.fromEntries(limitFields.map((field) => [field, request.maxOutputTokens])),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(tools.length === 0
      ? {}
      : {
          tools: tools.map(({ name, description, parameters }) => ({
            type: 'function',
            function: { name, description, parameters },
          })),
          ...(request.toolChoice === undefined
            ? {}
            : { tool_choice: wireToolChoice(request.toolChoice) }),
        }),
  };
}

/**
 * A message as OpenAI's format has it. Only the fields each role needs: Groq rejects `name`.
 * An assistant message that called tools keeps its text even when that is empty: the format
 * allows `content: null` there, but Workers AI's gpt-oss refuses it. A user message with
 * images sends parts: its text, then each image as a data URL (Workers AI's Gemma 4 takes
 * them, live check 2026-12-15; so do Gemini's and Ollama's OpenAI endpoints).
 */
export function wireMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  }
  if (message.role === 'user' && message.images && message.images.length > 0) {
    return {
      role: 'user',
      content: [
        { type: 'text', text: message.content },
        ...message.images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mimeType};base64,${image.data}` },
        })),
      ],
    };
  }
  const calls = message.role === 'assistant' ? (message.toolCalls ?? []) : [];
  if (calls.length > 0) {
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function wireToolChoice(choice: ToolChoice): unknown {
  return typeof choice === 'string'
    ? choice
    : { type: 'function', function: { name: choice.name } };
}

/**
 * Decodes one `data:` payload of the stream: text first, then pieces of tool calls, then the
 * rest. With `channel`, the text of a preamble is left out (see hidePreambles).
 */
function decodeChunk(data: string, channel?: HarmonyChannel): Decoded[] {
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

  const chunks: Decoded[] = [];
  if (parsed.data.response) chunks.push({ type: 'text', text: parsed.data.response });
  for (const whole of parsed.data.tool_calls ?? []) {
    const args = whole.arguments ?? {};
    chunks.push({
      type: 'call_piece',
      piece: {
        ...(whole.id ? { id: whole.id } : {}),
        name: whole.name,
        arguments: typeof args === 'string' ? args : JSON.stringify(args),
        whole: true,
      },
    });
  }
  for (const choice of parsed.data.choices ?? []) {
    if (channel && choice.token_ids) channel.read(choice.token_ids);
    if (choice.delta?.content && channel?.inPreamble !== true) {
      chunks.push({ type: 'text', text: choice.delta.content });
    }
    for (const delta of choice.delta?.tool_calls ?? []) {
      chunks.push({
        type: 'call_piece',
        piece: {
          ...(delta.index === null || delta.index === undefined ? {} : { index: delta.index }),
          ...(delta.id ? { id: delta.id } : {}),
          ...(delta.function?.name ? { name: delta.function.name } : {}),
          ...(delta.function?.arguments ? { arguments: delta.function.arguments } : {}),
        },
      });
    }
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
