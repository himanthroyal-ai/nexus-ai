import { z } from 'zod';
import { IMAGE_LIMITS, MessageImageSchema } from './attachments';
import { DocumentScopeSchema } from './documents';
import { UsedMemorySchema } from './memories';
import { CheckSchema, CitationSchema, FallbackReasonSchema, StepEventSchema } from './sse';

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

/** Where an answer's task stands: working, waiting for the user or the next request, or ended. */
export const AnswerRunStatusSchema = z.enum([
  'planning',
  'running',
  'awaiting_approval',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
]);
export type AnswerRunStatus = z.infer<typeof AnswerRunStatusSchema>;

/** A step of a task as it stands: what its last `step` event said. */
export const RunStepSchema = StepEventSchema.omit({ type: true, runId: true });
export type RunStep = z.infer<typeof RunStepSchema>;

/**
 * The task that wrote an answer (ARCHITECTURE §5.3), when it used tools: its steps, for the
 * timeline, and while it waits for the user, the step that waits (`awaiting_approval`).
 */
export const AnswerRunSchema = z.object({
  id: z.uuid(),
  status: AnswerRunStatusSchema,
  /** In order of their numbers. */
  steps: z.array(RunStepSchema),
});
export type AnswerRun = z.infer<typeof AnswerRunSchema>;

export const MessageSchema = z.object({
  id: z.uuid(),
  /** The message this one follows; null for a first message. Siblings share a parent. */
  parentId: z.uuid().nullable(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  /** The images a user message sent, in order. */
  images: z.array(MessageImageSchema),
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
   * The passages and web pages an answer cites, by their [n]. A citation whose document was
   * deleted since has no document id, title or snippet.
   */
  citations: z.array(CitationSchema),
  /** What the server checked about the answer, for the trust strip. */
  checks: z.array(CheckSchema),
  /** The task that wrote the answer, when it used tools; null otherwise. */
  run: AnswerRunSchema.nullable(),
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
  /**
   * The images the message sends, in order: uploaded and ready (/api/v1/attachments). An edit
   * may send its conversation's images again.
   */
  attachments: z
    .array(z.uuid())
    .max(IMAGE_LIMITS.maxPerMessage, 'A message can send up to 4 pictures.')
    .refine((ids) => new Set(ids).size === ids.length, 'Each picture can be sent once.')
    .optional(),
  /** Docs on: answer from these documents, citing them. Absent: Docs off. */
  documents: DocumentScopeSchema.optional(),
  /** Web on: the answer may search the web and read pages, citing them. Absent: Web off. */
  web: z.boolean().optional(),
  /**
   * Research on (the Web menu's Research): the answer is researched on the web, from a few
   * searches and the best pages they find, citing them. It implies Web on.
   */
  research: z.boolean().optional(),
});
export type SendMessage = z.infer<typeof SendMessageSchema>;

/**
 * A new answer to the same question: with Docs on, from these documents; with Web on, from the
 * web too; with Research on, researched.
 */
export const RegenerateSchema = z.strictObject({
  documents: DocumentScopeSchema.optional(),
  web: z.boolean().optional(),
  research: z.boolean().optional(),
});
export type Regenerate = z.infer<typeof RegenerateSchema>;

/**
 * Carries on an answer's agent run: with the user's decision on the call it waits on, or with
 * none for a run that paused because its last request had done what it could.
 */
export const ContinueRunSchema = z.strictObject({
  decision: z.enum(['approve', 'deny']).optional(),
});
export type ContinueRun = z.infer<typeof ContinueRunSchema>;

export const StopResponseSchema = z.object({
  /** False when no answer was being written. */
  stopped: z.boolean(),
});
export type StopResponse = z.infer<typeof StopResponseSchema>;
