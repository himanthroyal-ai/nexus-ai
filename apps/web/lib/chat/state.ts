import { visibleThread, type MessageTree } from '@nexus/core';
import type { ErrorBody, Feedback, Message, MessageList, StreamEvent } from '@nexus/shared';

/** A message as the chat screen holds it: the saved message, and what only this screen saw. */
export interface ChatMessage extends Message {
  /** Why the answer failed, as the stream explained it (`errorCode` alone after a reload). */
  readonly error?: ErrorBody | undefined;
  /** Its stream ended without `done`: the text may be incomplete. */
  readonly interrupted?: boolean | undefined;
}

/** What the user sent: the new message and its parent, or null for a regenerated answer. */
export type Question = { readonly content: string; readonly parentId: string | null } | null;

/** The answer being written: from the request until its stream ends. */
export interface TurnProgress {
  /** Known once the server has saved the turn (its `meta` event). */
  readonly assistantId: string | null;
  /** The user asked to stop it. */
  readonly stopping: boolean;
  /** What the user sent; shown at once, before the server confirms it. */
  readonly question: Question;
  /**
   * The message the turn continues from: the question's parent, or for a regenerated answer
   * the question it answers again.
   */
  readonly afterId: string | null;
}

export interface ChatState {
  /** Every message of the conversation: a tree (see messageTree). */
  readonly messages: readonly ChatMessage[];
  /** The last message of the visible branch. */
  readonly activeLeafId: string | null;
  readonly turn: TurnProgress | null;
}

export type ChatAction =
  | { readonly type: 'reset' }
  | { readonly type: 'loaded'; readonly list: MessageList }
  | {
      readonly type: 'turn_requested';
      readonly question: Question;
      readonly afterId: string | null;
    }
  /** The turn did not start (the screen shows why). */
  | { readonly type: 'turn_refused' }
  | {
      readonly type: 'turn_event';
      readonly event: StreamEvent;
      /** When the event arrived (ISO), for messages the server hasn't sent back yet. */
      readonly now: string;
    }
  /** `stopped`: the user stopped it and this screen closed the stream itself. */
  | { readonly type: 'turn_ended'; readonly end: 'done' | 'cut' | 'stopped' }
  | { readonly type: 'stopping' }
  | { readonly type: 'branch'; readonly leafId: string }
  | { readonly type: 'feedback'; readonly messageId: string; readonly feedback: Feedback | null };

export const EMPTY_CHAT: ChatState = { messages: [], activeLeafId: null, turn: null };

const isOpen = (message: Message): boolean =>
  message.status === 'pending' || message.status === 'streaming';

/** Fields of a message the stream doesn't fill in. */
const BLANK = {
  content: '',
  errorCode: null,
  model: null,
  provider: null,
  inputTokens: null,
  outputTokens: null,
  latencyMs: null,
  feedback: null,
  fallback: null,
  memories: [] as Message['memories'],
  forgottenMemories: 0,
  citations: [] as Message['citations'],
  checks: [] as Message['checks'],
} as const;

function update(
  messages: readonly ChatMessage[],
  id: string | null,
  change: (message: ChatMessage) => ChatMessage,
): readonly ChatMessage[] {
  if (id === null) return messages;
  return messages.map((message) => (message.id === id ? change(message) : message));
}

/**
 * Merges a list loaded from the server with what this screen has. The server's copy wins,
 * except while it is still open and this screen streamed the answer: the server saves an
 * answer only once it ends. Messages only this screen has are kept.
 */
function merge(local: readonly ChatMessage[], server: readonly Message[]): ChatMessage[] {
  const byId = new Map(local.map((message) => [message.id, message]));
  const merged: ChatMessage[] = server.map((saved) => {
    const mine = byId.get(saved.id);
    if (!mine) return saved;
    if (isOpen(saved) && !isOpen(mine)) return mine;
    return {
      ...saved,
      error: mine.error,
      interrupted: mine.interrupted,
      // An answer closed by the server's clean-up, not by its turn, was saved without it.
      fallback: saved.fallback ?? mine.fallback,
    };
  });
  const known = new Set(server.map((message) => message.id));
  return [...merged, ...local.filter((message) => !known.has(message.id))];
}

function onEvent(state: ChatState, event: StreamEvent, now: string): ChatState {
  const { turn } = state;
  if (!turn) return state;
  const { assistantId, question } = turn;
  switch (event.type) {
    case 'meta': {
      const added: ChatMessage[] = [];
      const exists = (id: string) => state.messages.some((message) => message.id === id);
      if (question && !exists(event.userMessageId)) {
        added.push({
          ...BLANK,
          id: event.userMessageId,
          parentId: question.parentId,
          role: 'user',
          content: question.content,
          status: 'complete',
          createdAt: now,
        });
      }
      if (!exists(event.assistantMessageId)) {
        added.push({
          ...BLANK,
          id: event.assistantMessageId,
          parentId: event.userMessageId,
          role: 'assistant',
          status: 'streaming',
          model: event.model?.id ?? null,
          provider: event.model?.provider ?? null,
          createdAt: now,
        });
      }
      return {
        messages: [...state.messages, ...added],
        activeLeafId: event.assistantMessageId,
        turn: { ...turn, assistantId: event.assistantMessageId },
      };
    }
    case 'fallback':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          model: event.model.id,
          provider: event.model.provider,
          // The first change names the model the user chose or the router first picked, as the
          // server saves it.
          fallback: message.fallback ?? { from: event.from, reason: event.reason },
        })),
      };
    case 'delta':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          content: message.content + event.text,
        })),
      };
    case 'usage':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          latencyMs: Math.round(event.totalMs),
        })),
      };
    case 'memories':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          memories: event.memories,
        })),
      };
    case 'revised':
      // The saved text: citations that matched no passage were taken out.
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          content: event.content,
        })),
      };
    case 'citations':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          citations: event.citations,
        })),
      };
    case 'checks':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          checks: event.checks,
        })),
      };
    case 'error':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          errorCode: event.error.code,
          error: event.error,
        })),
      };
    case 'done':
      return {
        ...state,
        messages: update(state.messages, assistantId, (message) => ({
          ...message,
          status: event.status,
        })),
      };
    default:
      // Titles are the screen's business; steps arrive in a later phase.
      return state;
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return EMPTY_CHAT;
    case 'loaded':
      return {
        messages: merge(state.messages, action.list.messages),
        // While an answer is being written, the screen's branch is the newer one.
        activeLeafId: state.turn ? state.activeLeafId : action.list.activeLeafId,
        turn: state.turn,
      };
    case 'turn_requested':
      return { ...state, turn: requested(action.question, action.afterId) };
    case 'turn_refused':
      return { ...state, turn: null };
    case 'turn_event':
      return onEvent(state, action.event, action.now);
    case 'turn_ended': {
      const assistantId = state.turn?.assistantId ?? null;
      // An answer still open was cut off (or closed by this screen): it was saved as stopped.
      const interrupted = action.end === 'cut';
      return {
        ...state,
        turn: null,
        messages: update(state.messages, assistantId, (message) =>
          isOpen(message) ? { ...message, status: 'cancelled', interrupted } : message,
        ),
      };
    }
    case 'stopping':
      return state.turn ? { ...state, turn: { ...state.turn, stopping: true } } : state;
    case 'branch':
      return { ...state, activeLeafId: action.leafId };
    case 'feedback':
      return {
        ...state,
        messages: update(state.messages, action.messageId, (message) => ({
          ...message,
          feedback: action.feedback,
        })),
      };
  }
}

function requested(question: Question, afterId: string | null): TurnProgress {
  return { assistantId: null, stopping: false, question, afterId };
}

/** The state of a brand-new conversation whose first message is being sent. */
export function firstTurnState(content: string): ChatState {
  return { ...EMPTY_CHAT, turn: requested({ content, parentId: null }, null) };
}

/**
 * The messages to show: the visible branch, or while a turn is starting, the branch it
 * continues (the screen adds the question and a placeholder for the answer).
 */
export function shownThread(tree: MessageTree<ChatMessage>, state: ChatState): ChatMessage[] {
  const { turn } = state;
  if (turn?.assistantId === null) {
    return turn.afterId === null ? [] : tree.path(turn.afterId);
  }
  return visibleThread(tree, state.activeLeafId);
}
