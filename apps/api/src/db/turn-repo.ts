import { AppError, type FoundPassage, type RecalledMemory } from '@nexus/core';
import { MemoryKindSchema, type DocumentScope } from '@nexus/shared';
import type { PostgrestError } from '@supabase/postgrest-js';
import { z } from 'zod';
import type { Db } from './client';
import type { Database } from './database.types';
import { dbFailure } from './errors';

type BeginTurnArgs = Database['public']['Functions']['begin_turn']['Args'];

const ThreadMessageSchema = z.object({
  id: z.string(),
  parent_id: z.string().nullable(),
  role: z.enum(['user', 'assistant', 'tool', 'system']),
  content: z.string(),
  status: z.string(),
  /** The images a user message sent, in order (private.message_images); none when absent. */
  images: z
    .array(
      z.object({
        id: z.string(),
        mime_type: z.string(),
        width: z.number(),
        height: z.number(),
      }),
    )
    .optional(),
});
export type ThreadRow = z.infer<typeof ThreadMessageSchema>;

/** A memory begin_turn or match_memories found (private.memory_candidates). */
const RecalledMemorySchema = z
  .object({
    id: z.string(),
    kind: MemoryKindSchema,
    content: z.string(),
    importance: z.number(),
    pinned: z.boolean(),
    standing: z.boolean(),
    similarity: z.number(),
    created_at: z.string(),
    last_accessed_at: z.string().nullable(),
  })
  .transform((row): RecalledMemory => ({
    id: row.id,
    kind: row.kind,
    content: row.content,
    importance: row.importance,
    pinned: row.pinned,
    standing: row.standing,
    similarity: row.similarity,
    createdAt: row.created_at,
    lastAccessedAt: row.last_accessed_at,
  }));

/** What begin_turn and begin_regenerate return (private.turn_context), as resume_agent_run does. */
export const TurnContextSchema = z.object({
  user_message_id: z.string(),
  assistant_message_id: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  summary_through_id: z.string().nullable(),
  /** The model the user chose for this conversation: a registry id, `auto`, or null. */
  model_preference: z.string().nullish(),
  /**
   * An answer in the conversation used the user's memories or documents, so its history is
   * private context (ADR-016).
   */
  private_context: z.boolean().default(false),
  timezone: z.string().nullish(),
  /** The latest messages of the thread, oldest first, ending with the question to answer. */
  thread: z.array(ThreadMessageSchema),
  preferences: z
    .object({
      custom_instructions: z.string(),
      response_style: z.string(),
      preferred_language: z.string(),
      /** The user's usual model: a registry id, or `auto`. */
      default_model: z.string(),
      /** Consent to providers that may train on prompts (ADR-016). */
      allow_training_providers: z.boolean(),
      /** Memories are used in answers (and looked up at all). */
      memory_enabled: z.boolean(),
      /** New memories are saved after answers. */
      memory_auto_extract: z.boolean(),
    })
    .partial()
    .nullable(),
  /** Memories for the answer to consider (begin_turn, given the message's embedding). */
  memories: z.array(RecalledMemorySchema).default([]),
});
export type TurnContext = z.infer<typeof TurnContextSchema>;

/** What a turn starts with, besides the message. */
export interface BeginOptions {
  /**
   * The share of today's free allowance left, 0 to 1, from the ModelCoordinator: below one half,
   * the user's daily cap shrinks with it (fair share). Absent when unknown.
   */
  readonly capacityLeft?: number;
  /** The message's embedding: with it, begin_turn returns memories to consider. */
  readonly query?: QueryVector | undefined;
  /** The ready images the message sends, in order (a new message only). */
  readonly attachments?: readonly string[] | undefined;
}

/** An embedding to search memories with, and the model that made it. */
export interface QueryVector {
  readonly vector: readonly number[];
  /** `EmbeddingModel.id`: only memories embedded by the same model are compared. */
  readonly model: string;
}

/** A passage as the document functions return it (DATABASE_DESIGN §5). */
const PassageFields = {
  chunk_id: z.string(),
  document_id: z.string(),
  document_title: z.string(),
  mime_type: z.string(),
  language: z.string().nullable(),
  ordinal: z.number().int(),
  content: z.string(),
  heading_path: z.string().nullable(),
  page_start: z.number().int().nullable(),
  page_end: z.number().int().nullable(),
  flagged: z.boolean(),
};

type PassageRow = z.infer<z.ZodObject<typeof PassageFields>>;

function passageOf(row: PassageRow, similarity: number | null): FoundPassage {
  return {
    chunkId: row.chunk_id,
    documentId: row.document_id,
    documentTitle: row.document_title,
    mimeType: row.mime_type,
    language: row.language,
    ordinal: row.ordinal,
    content: row.content,
    headingPath: row.heading_path,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    flagged: row.flagged,
    similarity,
  };
}

/** A passage hybrid_search_chunks returned. */
const FoundPassageSchema = z
  .object({ ...PassageFields, similarity: z.number().nullable() })
  .transform((row): FoundPassage => passageOf(row, row.similarity));

/** A passage an agent run numbered, with its number (resume_agent_run). */
export const NumberedPassageSchema = z
  .object({ n: z.number().int().positive(), ...PassageFields })
  .transform((row) => ({ n: row.n, passage: passageOf(row, null) }));

/** A search of the user's documents for a message. */
export interface DocumentSearch {
  /** The message: its words are searched for. Only the first 4,000 characters are used. */
  readonly text: string;
  /** Its embedding, to search by meaning too. */
  readonly query?: QueryVector | undefined;
  readonly scope: DocumentScope;
  /** Passages to return, at most. */
  readonly count: number;
}

/** The most of a message hybrid_search_chunks takes. */
export const SEARCH_TEXT_MAX_CHARS = 4_000;

/** Turn steps that run as the user, with their own token, so Row Level Security applies. */
export interface TurnRepo {
  /** Saves the user's message and an empty answer to fill. */
  beginTurn(
    conversationId: string,
    parentId: string | null,
    content: string,
    options?: BeginOptions,
  ): Promise<TurnContext>;
  /** Adds an empty answer beside an existing one, to the same question. */
  beginRegenerate(
    conversationId: string,
    assistantId: string,
    options?: BeginOptions,
  ): Promise<TurnContext>;
  /** Sets the title unless the conversation has one (a rename wins); true when it was set. */
  setTitleIfEmpty(conversationId: string, title: string): Promise<boolean>;
  /** Today's answers against the cap that applies now, as beginTurn would count them. */
  dailyUsage(options?: BeginOptions): Promise<DailyCount>;
  /** The user's memories to consider for a query: for a regenerated answer. */
  matchMemories(query: QueryVector, count?: number): Promise<RecalledMemory[]>;
  /**
   * Passages for a message from the user's ready documents, best first (hybrid_search_chunks):
   * by words and, with an embedding, by meaning.
   */
  searchDocuments(search: DocumentSearch, signal?: AbortSignal): Promise<FoundPassage[]>;
}

/** What daily_usage returns: today's answers, the cap that applies now and the full cap. */
const DailyCountSchema = z
  .object({ messages: z.number().int(), cap: z.number().int(), full_cap: z.number().int() })
  .transform(({ messages, cap, full_cap }) => ({ messages, cap, fullCap: full_cap }));
export type DailyCount = z.infer<typeof DailyCountSchema>;

export function turnRepo(db: Db): TurnRepo {
  return {
    async beginTurn(conversationId, parentId, content, options) {
      const args = {
        p_conversation_id: conversationId,
        p_parent_id: parentId,
        p_content: content,
        p_capacity_left: capacity(options),
        ...(options?.query && {
          p_query_embedding: vectorLiteral(options.query.vector),
          p_embedding_model: options.query.model,
        }),
        ...(options?.attachments &&
          options.attachments.length > 0 && { p_attachment_ids: [...options.attachments] }),
      };
      // The generated types can't express a nullable argument; a null parent starts the thread.
      const { data, error, status } = await db.rpc('begin_turn', args as BeginTurnArgs);
      if (error) throw turnFailure(error, status);
      return TurnContextSchema.parse(data);
    },

    async beginRegenerate(conversationId, assistantId, options) {
      const { data, error, status } = await db.rpc('begin_regenerate', {
        p_conversation_id: conversationId,
        p_assistant_id: assistantId,
        p_capacity_left: capacity(options),
      });
      if (error) throw turnFailure(error, status);
      return TurnContextSchema.parse(data);
    },

    async setTitleIfEmpty(conversationId, title) {
      const { data, error, status } = await db
        .from('conversations')
        .update({ title })
        .eq('id', conversationId)
        .eq('title', '')
        .select('id');
      if (error) throw dbFailure(error, status);
      return data.length > 0;
    },

    async dailyUsage(options) {
      const { data, error, status } = await db.rpc('daily_usage', {
        p_capacity_left: capacity(options),
      });
      if (error) throw dbFailure(error, status);
      return DailyCountSchema.parse(data);
    },

    async matchMemories(query, count) {
      const { data, error, status } = await db.rpc('match_memories', {
        p_query: vectorLiteral(query.vector),
        p_model: query.model,
        ...(count !== undefined && { p_count: count }),
      });
      if (error) throw dbFailure(error, status);
      return z.array(RecalledMemorySchema).parse(data);
    },

    async searchDocuments(search, signal) {
      const { scope } = search;
      const request = db.rpc('hybrid_search_chunks', {
        p_query_text: searchText(search.text),
        p_match_count: search.count,
        ...(search.query && {
          p_query_embedding: vectorLiteral(search.query.vector),
          p_embedding_model: search.query.model,
        }),
        ...(scope.scope === 'chosen' && {
          p_document_ids: scope.documentIds,
          p_kb_ids: scope.knowledgeBaseIds,
        }),
      });
      const { data, error, status } = await (signal ? request.abortSignal(signal) : request);
      if (error) throw dbFailure(error, status);
      return z.array(FoundPassageSchema).parse(data);
    },
  };
}

/**
 * A vector as pgvector reads it, `[0.01235,-0.2,…]`. Five decimal places are more than
 * `halfvec` keeps.
 */
export function vectorLiteral(vector: readonly number[]): string {
  return `[${vector.map((value) => String(Math.round(value * 100_000) / 100_000)).join(',')}]`;
}

/** The start of a message, as much as the search takes, never splitting a character. */
function searchText(text: string): string {
  return text.length <= SEARCH_TEXT_MAX_CHARS
    ? text
    : Array.from(text).slice(0, SEARCH_TEXT_MAX_CHARS).join('');
}

/** The share of the allowance left, to three places; undefined (left out) when unknown. */
export function capacity(options: BeginOptions | undefined): number | undefined {
  const share = options?.capacityLeft;
  if (share === undefined || !Number.isFinite(share)) return undefined;
  return Math.round(Math.min(1, Math.max(0, share)) * 1000) / 1000;
}

export const IMAGES_NOT_FOUND =
  'A picture this message sends isn’t here: it may not have finished uploading, or it was ' +
  'deleted. Attach it again.';

/** The turn functions raise named exceptions; each becomes a message the user can act on. */
const TURN_ERRORS: Readonly<Record<string, () => AppError>> = {
  not_signed_in: () => new AppError('unauthorized', 'Sign in to continue.'),
  onboarding_required: () =>
    new AppError('forbidden', 'Finish setting up your account before you start chatting.'),
  daily_limit_reached: () =>
    new AppError(
      'quota_exhausted',
      'You have used today’s free messages. They reset at midnight UTC.',
      { retryable: false },
    ),
  fair_share_limit_reached: () =>
    new AppError(
      'quota_exhausted',
      'Today’s free AI allowance is running low, so each person’s daily limit is lower for ' +
        'now, and you have reached it. Try again later.',
      { retryable: false },
    ),
  conversation_not_found: () => new AppError('not_found', 'Conversation not found.'),
  parent_not_found: () =>
    new AppError('not_found', 'The answer you replied to is not in this conversation.'),
  message_not_found: () => new AppError('not_found', 'That answer is not in this conversation.'),
  parent_must_be_assistant: () => new AppError('bad_request', 'A message must follow an answer.'),
  empty_message: () => new AppError('bad_request', 'Write a message first.'),
  attachment_not_found: () => new AppError('not_found', IMAGES_NOT_FOUND),
  too_many_images: () => new AppError('bad_request', 'A message can send up to 4 pictures.'),
};

function turnFailure(error: PostgrestError, status: number): Error {
  return TURN_ERRORS[error.message]?.() ?? dbFailure(error, status);
}
