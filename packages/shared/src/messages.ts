import { z } from 'zod';
import { DocumentScopeSchema } from './documents';
import { UsedMemorySchema } from './memories';
import { CheckSchema, CitationSchema, FallbackReasonSchema } from './sse';

/**
 * The longest message a user may send, in characters. Whether it fits the model is decided by
 * its estimated tokens when the turn starts (a too-long message is refused before it is saved).
 */
export const MESSAGE_MAX_CHARS = 32_000;

export const MessageStatusSchema = z.enum([
  'pending',
  'streaming',
  'complete',
  'error',
  'cancelled',
]);
export type MessageStatus = z.infer<typeof MessageStatusSchema>;

export const FeedbackReasonSchema = z.enum([
  'incorrect',
  'unhelpful',
  'unsafe',
  'bad_citation',
  'other',
]);
export type FeedbackReason = z.infer<typeof FeedbackReasonSchema>;

/** The signed-in user's rating of an answer. */
export const FeedbackSchema = z.object({
  rating: z.enum(['up', 'down']),
  /** Why the answer was rated down, when the user said. */
  reason: FeedbackReasonSchema.nullable(),
});
export type Feedback = z.infer<typeof FeedbackSchema>;

export const FeedbackRequestSchema = z
  .strictObject({
    rating: z.enum(['up', 'down']),
    reason: FeedbackReasonSchema.optional(),
  })
  .refine((feedback) => feedback.rating === 'down' || feedback.reason === undefined, {
    error: 'Only a down rating has a reason.',
    path: ['reason'],
  });
export type FeedbackRequest = z.infer<typeof FeedbackRequestSchema>;

/**
 * Another model wrote the answer: the one the user chose (or the router first picked), as
 * `provider:model`, and why it didn't.
 */
export const FallbackNoticeSchema = z.object({
  from: z.string(),
  reason: FallbackReasonSchema,
});
export type FallbackNotice = z.infer<typeof FallbackNoticeSchema>;

export const MessageSchema = z.object({
  id: z.uuid(),
  /** The message this one follows; null for a first message. Siblings share a parent. */
  parentId: z.uuid().nullable(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: MessageStatusSchema,
  /** Why an answer failed: an error code from @nexus/shared. */
  errorCode: z.string().nullable(),
  /** The model that wrote an answer, as `provider:model`. */
  model: z.string().nullable(),
  provider: z.string().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  latencyMs: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
  /** The signed-in user's rating of an answer. */
  feedback: FeedbackSchema.nullable(),
  /** Set when another model wrote the answer, as its stream said (`fallback` event). */
  fallback: FallbackNoticeSchema.nullable(),
  /** The memories the answer used that are still saved, in the order it ranked them. */
  memories: z.array(UsedMemorySchema),
  /** How many memories it used that have since been forgotten. */
  forgottenMemories: z.number().int().nonnegative(),
  /**
   * The passages an answer from documents cites, by their [n]. A citation whose document was
   * deleted since has no document id, title or snippet.
   */
  citations: z.array(CitationSchema),
  /** What the server checked about the answer, for the trust strip. */
  checks: z.array(CheckSchema),
});
export type Message = z.infer<typeof MessageSchema>;

/** Every message of a conversation (the whole tree), oldest first, and the active branch. */
export const MessageListSchema = z.object({
  conversationId: z.uuid(),
  /** The last message of the visible branch. */
  activeLeafId: z.uuid().nullable(),
  messages: z.array(MessageSchema),
});
export type MessageList = z.infer<typeof MessageListSchema>;

export const SendMessageSchema = z.strictObject({
  content: z.string().trim().min(1, 'Write a message first.').max(MESSAGE_MAX_CHARS),
  /**
   * The answer this message follows; null for the first message. Editing a message sends the
   * new text with the edited message's parent, which adds a sibling.
   */
  parentId: z.uuid().nullable(),
  /** Docs on: answer from these documents, citing them. Absent: Docs off. */
  documents: DocumentScopeSchema.optional(),
});
export type SendMessage = z.infer<typeof SendMessageSchema>;

/** A new answer to the same question: with Docs on, from these documents. */
export const RegenerateSchema = z.strictObject({
  documents: DocumentScopeSchema.optional(),
});
export type Regenerate = z.infer<typeof RegenerateSchema>;

export const StopResponseSchema = z.object({
  /** False when no answer was being written. */
  stopped: z.boolean(),
});
export type StopResponse = z.infer<typeof StopResponseSchema>;
