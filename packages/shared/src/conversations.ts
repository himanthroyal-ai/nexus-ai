import { z } from 'zod';

export const ConversationSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  pinned: z.boolean(),
  archived: z.boolean(),
  projectId: z.uuid().nullable(),
  modelPreference: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/** One page of the sidebar: pinned first, then most recently updated. */
export const ConversationPageSchema = z.object({
  items: z.array(ConversationSchema),
  /** Pass as `cursor` to get the next page; null on the last page. */
  nextCursor: z.string().nullable(),
});
export type ConversationPage = z.infer<typeof ConversationPageSchema>;

/** Search text: titles contain it, or messages contain its words. */
export const SEARCH_QUERY_MAX_CHARS = 200;
/** In a search snippet, a matched word sits between these two private-use characters. */
export const SNIPPET_MATCH_START = '\uE000';
export const SNIPPET_MATCH_END = '\uE001';

export const ConversationSearchResultSchema = z.object({
  conversation: ConversationSchema,
  /**
   * Words around the best match in the conversation's messages, the matched words marked with
   * SNIPPET_MATCH_START and SNIPPET_MATCH_END; null when only the title matched. Plain text.
   */
  snippet: z.string().nullable(),
});
export type ConversationSearchResult = z.infer<typeof ConversationSearchResultSchema>;

/** Search results, best first: title matches, then message matches, then the most recent. */
export const ConversationSearchSchema = z.object({
  items: z.array(ConversationSearchResultSchema),
});
export type ConversationSearch = z.infer<typeof ConversationSearchSchema>;

/** Conversations one person may keep, archived ones included (limit_conversations). */
export const CONVERSATION_LIMIT = 5000;

const TitleSchema = z.string().trim().max(200);
const ModelPreferenceSchema = z.string().min(1).max(128);

export const CreateConversationSchema = z.strictObject({
  title: TitleSchema.optional(),
  projectId: z.uuid().optional(),
  modelPreference: ModelPreferenceSchema.optional(),
});
export type CreateConversation = z.infer<typeof CreateConversationSchema>;

export const UpdateConversationSchema = z
  .strictObject({
    title: TitleSchema.optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    /** null removes the conversation from its project. */
    projectId: z.uuid().nullable().optional(),
    modelPreference: ModelPreferenceSchema.nullable().optional(),
    /** Shows another branch: the last message of the branch to show. */
    activeLeafId: z.uuid().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Send at least one field to change.');
export type UpdateConversation = z.infer<typeof UpdateConversationSchema>;
