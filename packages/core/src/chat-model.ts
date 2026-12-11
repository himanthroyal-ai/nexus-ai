/**
 * The chat-model port (ARCHITECTURE §3). Provider adapters in apps/api implement ChatModel;
 * engines and the turn runner depend only on this interface, and tests plug in fakes.
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  readonly role: ChatRole;
  readonly content: string;
}

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  /** Upper bound on generated tokens. */
  readonly maxOutputTokens: number;
  readonly temperature?: number;
}

export type FinishReason = 'stop' | 'length' | 'content_filter' | 'other';

/**
 * What a model stream yields. Adapters merge all the text of one network read into a single
 * `text` chunk, so the turn runner writes it to the client in one go (ADR-015). `usage` holds
 * totals for the whole call; if more than one arrives, the last one counts.
 */
export type ChatChunk =
  | { readonly type: 'text'; readonly text: string }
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
