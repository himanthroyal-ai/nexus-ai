import { z } from 'zod';
import { ErrorBodySchema } from './errors';
import { UsedMemorySchema } from './memories';

/**
 * Server-sent events emitted while an answer is generated (ARCHITECTURE §6).
 * Each SSE message is `event: <type>` + `data: <json>`, where the JSON repeats `type`
 * so a single discriminated union can validate any event.
 */

const Id = z.string().min(1);

/** A model, by its registry id (`provider:model`) and its provider. */
export const ModelRefSchema = z.object({ id: Id, provider: Id });

export const MetaEventSchema = z.object({
  type: z.literal('meta'),
  conversationId: Id,
  userMessageId: Id,
  assistantMessageId: Id,
  /** The model chosen to answer. Absent when none could: the turn then ends with an error. */
  model: ModelRefSchema.optional(),
  traceId: Id,
});

/**
 * Why another model writes the answer (ARCHITECTURE §7): the one chosen, or picked by the user,
 * was rate limited, too slow, failing, or not set up; the conversation was too long for it; it
 * can't do what the message needs; or it may train on prompts, and the user hasn't agreed, is
 * in a region where it isn't offered, or the prompt holds private material (ADR-016).
 */
export const FallbackReasonSchema = z.enum([
  'rate_limited',
  'timeout',
  'unavailable',
  'too_long',
  'unsupported',
  'no_consent',
  'region',
  'private_context',
]);
export type FallbackReason = z.infer<typeof FallbackReasonSchema>;

/** Another model writes the answer: always before its first word. */
export const FallbackEventSchema = z.object({
  type: z.literal('fallback'),
  /** The model that writes the answer now. */
  model: ModelRefSchema,
  /** The registry id of the model it replaces. */
  from: Id,
  reason: FallbackReasonSchema,
});

export const DeltaEventSchema = z.object({
  type: z.literal('delta'),
  text: z.string(),
});

export const StepEventSchema = z.object({
  type: z.literal('step'),
  runId: Id,
  index: z.number().int().nonnegative(),
  kind: z.enum(['plan', 'tool', 'verify', 'note']),
  label: z.string().min(1),
  status: z.enum(['running', 'done', 'failed']),
  detail: z.string().optional(),
});

export const ApprovalRequiredEventSchema = z.object({
  type: z.literal('approval_required'),
  runId: Id,
  executionId: Id,
  tool: Id,
  arguments: z.record(z.string(), z.unknown()),
});

export const ContinueEventSchema = z.object({
  type: z.literal('continue'),
  runId: Id,
});

export const CitationSchema = z.object({
  /** The `[n]` marker used in the answer text. */
  n: z.number().int().positive(),
  sourceType: z.enum(['chunk', 'web', 'memory']),
  /** The document's title or the page's; empty once a cited document is deleted. */
  title: z.string(),
  url: z.url({ protocol: /^https?$/ }).optional(),
  /** Absent once the cited document is deleted. */
  documentId: Id.optional(),
  page: z.number().int().positive().optional(),
  /**
   * The cited passage's place in its document, from 0, for the document viewer; absent once the
   * document is deleted.
   */
  passage: z.number().int().nonnegative().optional(),
  /** The words of the source that back the answer; empty once a cited document is deleted. */
  snippet: z.string(),
  /** What the answer said with it was found in the source (ARCHITECTURE §9). */
  verified: z.boolean().optional(),
});
export type Citation = z.infer<typeof CitationSchema>;

export const CitationsEventSchema = z.object({
  type: z.literal('citations'),
  citations: z.array(CitationSchema),
});

/**
 * The answer's text as saved, sent before its citations when it differs from what streamed:
 * citation marks that matched no source were taken out.
 */
export const RevisedEventSchema = z.object({
  type: z.literal('revised'),
  content: z.string(),
});

export const CheckSchema = z.object({
  id: Id,
  label: z.string().min(1),
  status: z.enum(['pass', 'warn', 'fail', 'info']),
});
export type Check = z.infer<typeof CheckSchema>;

export const ChecksEventSchema = z.object({
  type: z.literal('checks'),
  checks: z.array(CheckSchema),
});

/** The conversation got its automatic title (first answers only). */
export const TitleEventSchema = z.object({
  type: z.literal('title'),
  title: z.string().min(1).max(200),
});

export const UsageEventSchema = z.object({
  type: z.literal('usage'),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  firstTokenMs: z.number().nonnegative(),
  totalMs: z.number().nonnegative(),
});

/** The memories the answer used (ARCHITECTURE §9): sent with the answer's end, when it used any. */
export const MemoriesEventSchema = z.object({
  type: z.literal('memories'),
  memories: z.array(UsedMemorySchema).min(1).max(20),
});

export const ErrorEventSchema = z.object({
  type: z.literal('error'),
  error: ErrorBodySchema,
});

export const DoneEventSchema = z.object({
  type: z.literal('done'),
  status: z.enum(['complete', 'cancelled', 'error']),
});

export const StreamEventSchema = z.discriminatedUnion('type', [
  MetaEventSchema,
  FallbackEventSchema,
  DeltaEventSchema,
  StepEventSchema,
  ApprovalRequiredEventSchema,
  ContinueEventSchema,
  RevisedEventSchema,
  CitationsEventSchema,
  ChecksEventSchema,
  TitleEventSchema,
  MemoriesEventSchema,
  UsageEventSchema,
  ErrorEventSchema,
  DoneEventSchema,
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;
export type StreamEventType = StreamEvent['type'];

/** Comment line that keeps idle connections open; ignored by parsers. */
export const SSE_HEARTBEAT = ': ping\n\n';

export function encodeSseEvent(event: StreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** A raw SSE message before JSON decoding. */
export interface SseMessage {
  event: string;
  data: string;
}

export interface SseParser {
  /** Feed the next decoded text chunk; chunk boundaries may fall anywhere. */
  push(chunk: string): void;
}

/**
 * Incremental parser for the SSE wire format (WHATWG HTML §9.2).
 * Handles `\n` and `\r\n` line endings, comments, multi-line `data`, and arbitrary chunk splits.
 * A message still unterminated when the stream ends is discarded, as the spec requires.
 */
export function createSseParser(onMessage: (message: SseMessage) => void): SseParser {
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];

  const dispatch = (): void => {
    if (dataLines.length > 0) {
      onMessage({ event: eventName === '' ? 'message' : eventName, data: dataLines.join('\n') });
    }
    eventName = '';
    dataLines = [];
  };

  const processLine = (rawLine: string): void => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
    // `id` and `retry` are not used by this protocol.
  };

  return {
    push(chunk: string): void {
      buffer += chunk;
      // Walk the buffer with an index and slice once at the end: O(n) per chunk.
      let start = 0;
      let newline = buffer.indexOf('\n', start);
      while (newline !== -1) {
        processLine(buffer.slice(start, newline));
        start = newline + 1;
        newline = buffer.indexOf('\n', start);
      }
      if (start > 0) buffer = buffer.slice(start);
    },
  };
}

/** Decodes and validates one SSE message as a NEXUS stream event. */
export function parseStreamEvent(message: SseMessage): StreamEvent {
  const parsed: unknown = JSON.parse(message.data);
  const event = StreamEventSchema.parse(parsed);
  if (event.type !== message.event) {
    throw new Error(
      `SSE event name "${message.event}" does not match payload type "${event.type}"`,
    );
  }
  return event;
}
