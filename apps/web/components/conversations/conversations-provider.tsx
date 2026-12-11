'use client';

import type { Conversation } from '@nexus/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
  type ReactNode,
} from 'react';
import { ApiError } from '@/lib/api';
import { deleteConversation, listConversations, updateConversation } from '@/lib/chat/api';
import {
  conversationListReducer,
  LOADING_LIST,
  type ConversationChanges,
  type ConversationListState,
} from '@/lib/chat/conversation-list';

interface ConversationsContextValue {
  readonly list: ConversationListState;
  /** A problem with the last change, for the sidebar to show. */
  readonly notice: string | null;
  readonly dismissNotice: () => void;
  readonly reload: () => void;
  readonly loadMore: () => void;
  readonly find: (id: string | null) => Conversation | undefined;
  /** A conversation the chat screen created or opened. */
  readonly upsert: (conversation: Conversation) => void;
  /** What the chat screen learned from a stream: a new title, new activity. */
  readonly change: (id: string, changes: ConversationChanges) => void;
  readonly rename: (conversation: Conversation, title: string) => Promise<void>;
  readonly setPinned: (conversation: Conversation, pinned: boolean) => Promise<void>;
  /** Resolves true once the conversation is gone. */
  readonly remove: (conversation: Conversation) => Promise<boolean>;
}

const ConversationsContext = createContext<ConversationsContextValue | null>(null);

/**
 * The signed-in user's conversations, shared by the sidebar (both the column and the drawer)
 * and the chat screen, so a new chat, a new title or a rename shows everywhere at once.
 */
export function ConversationsProvider({ children }: { readonly children: ReactNode }) {
  const [list, dispatch] = useReducer(conversationListReducer, LOADING_LIST);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listConversations(null, { signal: controller.signal }).then(
      (page) => {
        dispatch({ type: 'first_page', page });
      },
      () => {
        if (!controller.signal.aborted) dispatch({ type: 'first_page_failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  const reload = useCallback(() => {
    dispatch({ type: 'reload' });
    setAttempt((current) => current + 1);
  }, []);

  const { nextCursor, loadingMore } = list;
  const loadMore = useCallback(() => {
    if (loadingMore || nextCursor === null) return;
    dispatch({ type: 'more' });
    listConversations(nextCursor).then(
      (page) => {
        dispatch({ type: 'next_page', page });
      },
      () => {
        dispatch({ type: 'next_page_failed' });
        setNotice('More chats could not be loaded. Try again.');
      },
    );
  }, [loadingMore, nextCursor]);

  const { items } = list;
  const find = useCallback(
    (id: string | null) => (id === null ? undefined : items.find((item) => item.id === id)),
    [items],
  );

  const upsert = useCallback((conversation: Conversation) => {
    dispatch({ type: 'upsert', conversation });
  }, []);

  const change = useCallback((id: string, changes: ConversationChanges) => {
    dispatch({ type: 'change', id, changes });
  }, []);

  // Rename and pin show at once, and go back if the server refuses.
  const update = useCallback(
    async (conversation: Conversation, patch: { title?: string; pinned?: boolean }) => {
      dispatch({ type: 'change', id: conversation.id, changes: patch });
      try {
        dispatch({
          type: 'upsert',
          conversation: await updateConversation(conversation.id, patch),
        });
      } catch {
        const { title, pinned } = conversation;
        dispatch({ type: 'change', id: conversation.id, changes: { title, pinned } });
        setNotice(
          patch.title === undefined
            ? 'The chat could not be pinned or unpinned. Try again.'
            : 'The chat could not be renamed. Try again.',
        );
      }
    },
    [],
  );

  const rename = useCallback(
    (conversation: Conversation, title: string) => {
      const next = title.trim();
      if (next === '' || next === conversation.title) return Promise.resolve();
      return update(conversation, { title: next });
    },
    [update],
  );

  const setPinned = useCallback(
    (conversation: Conversation, pinned: boolean) => update(conversation, { pinned }),
    [update],
  );

  const remove = useCallback(async (conversation: Conversation) => {
    try {
      await deleteConversation(conversation.id);
    } catch (error) {
      // Already gone (deleted in another tab, say): the same outcome.
      if (!(error instanceof ApiError && error.status === 404)) {
        setNotice('The chat could not be deleted. Try again.');
        return false;
      }
    }
    dispatch({ type: 'remove', id: conversation.id });
    return true;
  }, []);

  const dismissNotice = useCallback(() => {
    setNotice(null);
  }, []);

  const value = useMemo<ConversationsContextValue>(
    () => ({
      list,
      notice,
      dismissNotice,
      reload,
      loadMore,
      find,
      upsert,
      change,
      rename,
      setPinned,
      remove,
    }),
    [
      list,
      notice,
      dismissNotice,
      reload,
      loadMore,
      find,
      upsert,
      change,
      rename,
      setPinned,
      remove,
    ],
  );

  return <ConversationsContext value={value}>{children}</ConversationsContext>;
}

export function useConversations(): ConversationsContextValue {
  const value = useContext(ConversationsContext);
  if (!value) throw new Error('useConversations must be used inside ConversationsProvider');
  return value;
}
