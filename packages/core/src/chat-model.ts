/**
 * The chat-model port (ARCHITECTURE §3). Provider adapters in apps/api implement ChatModel;
 * engines and the turn runner depend only on this interface, and tests plug in fakes.
 */

export type ChatRole = 'system' | 'user' | 'assistant';

/**
 * A call to a tool that the model asked for. `arguments` is the JSON text the model wrote, not
 * yet parsed or checked: the agent checks it against the tool's schema before anything runs.
 */
export interface ToolCall {
  /** The provider's id for the call, which its result must quote. */
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

/** The image types a model is shown: what the browser saves an attached image as. */
export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

/** An image a user message shows the model: the file's bytes, base64-encoded. */
export interface ChatImage {
  readonly mimeType: ImageMimeType;
  readonly data: string;
}

/**
 * A message of the conversation. A user message may show images, which only a model that can
 * see takes (the `vision` capability). An assistant message may call tools, and each call's
 * result comes back as a `tool` message that names the call.
 */
export type ChatMessage =
  | { readonly role: 'system'; readonly content: string }
  | {
      readonly role: 'user';
      readonly content: string;
      readonly images?: readonly ChatImage[] | undefined;
    }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
    }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

/** A tool the model may call. `parameters` is a JSON Schema object describing its arguments. */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/**
 * Whether the model must call a tool: `auto` lets it choose, `required` makes it call one,
 * `none` forbids it, and a name makes it call that tool. Adapters keep `none` by leaving the
 * tools out of the request, because providers don't all keep to it; the prompt should also say
 * that tools are off, since a model asked to use one may call it all the same.
 */
export type ToolChoice = 'auto' | 'none' | 'required' | { readonly name: string };

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  /** Upper bound on generated tokens. */
  readonly maxOutputTokens: number;
  readonly temperature?: number;
  /** Tools the model may call. Without any, it can only answer in text. */
  readonly tools?: readonly ToolSpec[];
  /** `auto` when left out. */
  readonly toolChoice?: ToolChoice;
}

export type FinishReason = 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'other';

/**
 * What a model stream yields. Adapters merge all the text of one network read into a single
 * `text` chunk, so the turn runner writes it to the client in one go (ADR-015). A `tool_call`
 * is whole: adapters gather its pieces and yield it before `finish`, whose reason is then
 * `tool_calls`. `usage` holds totals for the whole call; if more than one arrives, the last one
 * counts.
 */
export type ChatChunk =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'tool_call'; readonly call: ToolCall }
  | { readonly type: 'usage'; readonly inputTokens: number; readonly outputTokens: number }
  | { readonly type: 'finish'; readonly reason: FinishReason };

export interface ChatModelInfo {
  /** Provider id, as in `model_providers.id` (e.g. `groq`). */
  readonly provider: string;
  /** Model id, as the provider names it (e.g. `openai/gpt-oss-120b`). */
  readonly model: string;
  /**
   * The most tokens one request may use, prompt and answer together: the context window, or a
   * provider's tokens-per-minute limit when that is smaller (Groq's free tier: 8K a minute).
   */
  readonly contextTokens: number;
  /** Tokens reserved for each answer, hidden reasoning included. */
  readonly outputTokens: number;
}

/** The registry id of a model (`provider:model`, as in `models.id`). */
export function modelId(info: Pick<ChatModelInfo, 'provider' | 'model'>): string {
  return `${info.provider}:${info.model}`;
}

export interface ChatModel {
  readonly info: ChatModelInfo;
  /**
   * Streams one completion. Every failure is thrown as a ChatModelError. Aborting `signal`
   * releases the upstream request and ends the stream with a `cancelled` error.
   */
  stream(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk>;
}

export type ChatModelErrorCode =
  /** The provider's limits; wait `retryAfterMs` before trying this model again. */
  | 'rate_limited'
  /** Network failure, 5xx, overload, or a stream that ended early. */
  | 'unavailable'
  /** No response, or no data, in time. */
  | 'timeout'
  /** The provider refused the request: our bug, or a prompt it won't take. */
  | 'invalid_request'
  /** Missing or rejected API key: a configuration problem. */
  | 'unauthorized'
  /** Something the provider sent that we can't read. */
  | 'bad_response'
  /** The caller aborted. */
  | 'cancelled';

const RETRYABLE_CODES: ReadonlySet<ChatModelErrorCode> = new Set<ChatModelErrorCode>([
  'rate_limited',
  'unavailable',
  'timeout',
  'bad_response',
]);

/**
 * A failed model call. `message` is for logs only: it may describe provider behaviour, so it is
 * never shown to users (the turn runner maps `code` to its own wording).
 */
export class ChatModelError extends Error {
  override readonly name = 'ChatModelError';
  readonly code: ChatModelErrorCode;
  /** Whether another attempt, or another model, may succeed. */
  readonly retryable: boolean;
  /** For `rate_limited`: how long the provider asked us to wait. */
  readonly retryAfterMs: number | undefined;
  /** The provider's HTTP status, when there was one. */
  readonly status: number | undefined;
  /** The provider's own error code or type, when it sent one (for logs). */
  readonly providerCode: string | undefined;

  constructor(
    code: ChatModelErrorCode,
    message: string,
    options?: { status?: number; retryAfterMs?: number; providerCode?: string; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.retryable = RETRYABLE_CODES.has(code);
    this.retryAfterMs = options?.retryAfterMs;
    this.status = options?.status;
    this.providerCode = options?.providerCode;
  }
}

export function isChatModelError(error: unknown): error is ChatModelError {
  return error instanceof ChatModelError;
}
