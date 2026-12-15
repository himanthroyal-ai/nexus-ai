import {
  PERSONAL,
  ConversationPageSchema,
  ConversationSchema,
  ConversationSearchSchema,
  FeedbackSchema,
  MessageListSchema,
  ModelListSchema,
  StopResponseSchema,
  type Conversation,
  type ConversationPage,
  type ContinueRun,
  type ConversationSearch,
  type Feedback,
  type FeedbackRequest,
  type MessageList,
  type ModelList,
  type Regenerate,
  type SendMessage,
} from '@nexus/shared';
import { z } from 'zod';
import { apiEventStream, apiRequest, type RequestOptions } from '@/lib/api';

const conversationPath = (conversationId: string) =>
  `/api/v1/conversations/${encodeURIComponent(conversationId)}`;
const messagePath = (conversationId: string, messageId: string) =>
  `${conversationPath(conversationId)}/messages/${encodeURIComponent(messageId)}`;

/** Conversations per page of the sidebar. */
const PAGE_SIZE = 30;

/** One page of the sidebar: pinned first, then the most recently active. */
export function listConversations(
  cursor: string | null,
  options?: RequestOptions & {
    /** A project's id: its chats only. null: the Personal chats, in no project. */
    readonly project?: string | null;
  },
): Promise<ConversationPage> {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor !== null) query.set('cursor', cursor);
  const { project, ...request } = options ?? {};
  if (project !== undefined) query.set('project', project ?? PERSONAL);
  return apiRequest(`/api/v1/conversations?${query.toString()}`, ConversationPageSchema, request);
}

/** Conversations whose title contains `text`, or whose messages contain its words. */
export function searchConversations(
  text: string,
  options?: RequestOptions & {
    /** The most to find; the server's default is 20. */
    readonly limit?: number;
  },
): Promise<ConversationSearch> {
  const query = new URLSearchParams({ q: text });
  const { limit, ...request } = options ?? {};
  if (limit !== undefined) query.set('limit', String(limit));
  return apiRequest(
    `/api/v1/conversations/search?${query.toString()}`,
    ConversationSearchSchema,
    request,
  );
}

/** Renames or pins a conversation, or chooses the model that answers in it. */
export function updateConversation(
  conversationId: string,
  patch: {
    readonly title?: string;
    readonly pinned?: boolean;
    /** `auto` or a model's id; null goes back to the user's default. */
    readonly modelPreference?: string | null;
    /** Moves it into a project; null takes it back to Personal. */
    readonly projectId?: string | null;
  },
  options?: RequestOptions,
): Promise<Conversation> {
  return apiRequest(conversationPath(conversationId), ConversationSchema, {
    ...options,
    method: 'PATCH',
    body: patch,
  });
}

/** Deletes a conversation with all its messages. */
export async function deleteConversation(
  conversationId: string,
  options?: RequestOptions,
): Promise<void> {
  await apiRequest(conversationPath(conversationId), z.undefined(), {
    ...options,
    method: 'DELETE',
  });
}

/**
 * Starts a conversation, in a project if given; without `modelPreference`, the user's default
 * model answers in it.
 */
export function createConversation(
  body: { readonly modelPreference?: string; readonly projectId?: string } = {},
  options?: RequestOptions,
): Promise<Conversation> {
  return apiRequest('/api/v1/conversations', ConversationSchema, {
    ...options,
    method: 'POST',
    body,
  });
}

export function fetchConversation(
  conversationId: string,
  options?: RequestOptions,
): Promise<Conversation> {
  return apiRequest(conversationPath(conversationId), ConversationSchema, options);
}

export function fetchMessages(
  conversationId: string,
  options?: RequestOptions,
): Promise<MessageList> {
  return apiRequest(`${conversationPath(conversationId)}/messages`, MessageListSchema, options);
}

/** Sends a message; the response streams the answer (see readTurnEvents). */
export function sendMessage(
  conversationId: string,
  message: SendMessage,
  signal: AbortSignal,
): Promise<Response> {
  return apiEventStream(`${conversationPath(conversationId)}/messages`, {
    body: message,
    signal,
  });
}

/** Asks for a new answer beside `messageId`; the response streams it. */
export function regenerateAnswer(
  conversationId: string,
  messageId: string,
  signal: AbortSignal,
  request: Regenerate = {},
): Promise<Response> {
  return apiEventStream(`${messagePath(conversationId, messageId)}/regenerate`, {
    // Without Docs there is nothing to say.
    body: request.documents ? request : undefined,
    signal,
  });
}

/**
 * Carries an answer's task on, in a new request whose response streams the rest of the answer:
 * with the user's decision on the call it waits on, or with none after a `continue` event.
 */
export function continueRun(
  conversationId: string,
  runId: string,
  signal: AbortSignal,
  decision?: ContinueRun['decision'],
): Promise<Response> {
  return apiEventStream(`${conversationPath(conversationId)}/runs/${encodeURIComponent(runId)}`, {
    body: decision === undefined ? undefined : { decision },
    signal,
  });
}

/** Stops the answer being written; resolves once what was written is saved. */
export async function stopAnswer(
  conversationId: string,
  options?: RequestOptions,
): Promise<boolean> {
  const { stopped } = await apiRequest(
    `${conversationPath(conversationId)}/stop`,
    StopResponseSchema,
    {
      timeoutMs: 15_000,
      ...options,
      method: 'POST',
    },
  );
  return stopped;
}

/** Remembers which branch is shown: the last message of the visible thread. */
export function saveActiveLeaf(
  conversationId: string,
  activeLeafId: string,
  options?: RequestOptions,
): Promise<Conversation> {
  return apiRequest(conversationPath(conversationId), ConversationSchema, {
    ...options,
    method: 'PATCH',
    body: { activeLeafId },
  });
}

export function rateAnswer(
  conversationId: string,
  messageId: string,
  request: FeedbackRequest,
  options?: RequestOptions,
): Promise<Feedback> {
  return apiRequest(`${messagePath(conversationId, messageId)}/feedback`, FeedbackSchema, {
    ...options,
    method: 'PUT',
    body: request,
  });
}

export async function clearRating(
  conversationId: string,
  messageId: string,
  options?: RequestOptions,
): Promise<void> {
  await apiRequest(`${messagePath(conversationId, messageId)}/feedback`, z.undefined(), {
    ...options,
    method: 'DELETE',
  });
}

/** The models the user can choose, with how each stands now: its health and free quota. */
export function fetchModels(options?: RequestOptions): Promise<ModelList> {
  return apiRequest('/api/v1/models', ModelListSchema, options);
}
