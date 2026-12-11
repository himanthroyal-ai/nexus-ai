import { AppError } from '@nexus/core';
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
});
export type ThreadRow = z.infer<typeof ThreadMessageSchema>;

/** What begin_turn and begin_regenerate return (private.turn_context). */
const TurnContextSchema = z.object({
  user_message_id: z.string(),
  assistant_message_id: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  summary_through_id: z.string().nullable(),
  timezone: z.string().nullish(),
  /** The latest messages of the thread, oldest first, ending with the question to answer. */
  thread: z.array(ThreadMessageSchema),
  preferences: z
    .object({
      custom_instructions: z.string(),
      response_style: z.string(),
      preferred_language: z.string(),
    })
    .partial()
    .nullable(),
});
export type TurnContext = z.infer<typeof TurnContextSchema>;

/** Turn steps that run as the user, with their own token, so Row Level Security applies. */
export interface TurnRepo {
  /** Saves the user's message and an empty answer to fill. */
  beginTurn(conversationId: string, parentId: string | null, content: string): Promise<TurnContext>;
  /** Adds an empty answer beside an existing one, to the same question. */
  beginRegenerate(conversationId: string, assistantId: string): Promise<TurnContext>;
  /** Sets the title unless the conversation has one (a rename wins); true when it was set. */
  setTitleIfEmpty(conversationId: string, title: string): Promise<boolean>;
}

export function turnRepo(db: Db): TurnRepo {
  return {
    async beginTurn(conversationId, parentId, content) {
      const args = { p_conversation_id: conversationId, p_parent_id: parentId, p_content: content };
      // The generated types can't express a nullable argument; a null parent starts the thread.
      const { data, error, status } = await db.rpc('begin_turn', args as BeginTurnArgs);
      if (error) throw turnFailure(error, status);
      return TurnContextSchema.parse(data);
    },

    async beginRegenerate(conversationId, assistantId) {
      const { data, error, status } = await db.rpc('begin_regenerate', {
        p_conversation_id: conversationId,
        p_assistant_id: assistantId,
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
  };
}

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
  conversation_not_found: () => new AppError('not_found', 'Conversation not found.'),
  parent_not_found: () =>
    new AppError('not_found', 'The answer you replied to is not in this conversation.'),
  message_not_found: () => new AppError('not_found', 'That answer is not in this conversation.'),
  parent_must_be_assistant: () => new AppError('bad_request', 'A message must follow an answer.'),
  empty_message: () => new AppError('bad_request', 'Write a message first.'),
};

function turnFailure(error: PostgrestError, status: number): Error {
  return TURN_ERRORS[error.message]?.() ?? dbFailure(error, status);
}
