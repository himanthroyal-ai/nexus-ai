'use client';

import type { Conversation } from '@nexus/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useProjects } from '@/components/projects/projects-provider';
import { ApiError } from '@/lib/api';
import { deleteConversation, listConversations, updateConversation } from '@/lib/chat/api';
import {
  conversationListReducer,
  LOADING_LIST,
  type ConversationChanges,
  type ConversationListState,
  titleOf,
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
  /** Moves a chat into a project, or with null to Personal. Resolves true once it has moved. */
  readonly move: (conversation: Conversation, projectId: string | null) => Promise<boolean>;
  /** What the last move did, said politely: "Moved “Tomatoes” to Garden." */
  readonly moved: string | null;
  readonly dismissMoved: () => void;
}

const ConversationsContext = createContext<ConversationsContextValue | null>(null);

/**
 * The signed-in user's conversations in the chosen project (or Personal), shared by the sidebar
 * (both the column and the drawer) and the chat screen, so a new chat, a new title or a rename
 * shows everywhere at once.
 */
export function ConversationsProvider({ children }: { readonly children: ReactNode }) {
  const [loaded, dispatch] = useReducer(conversationListReducer, LOADING_LIST);
  // The project the loaded list is of: another project's list is never shown, even briefly.
  const [loadedFor, setLoadedFor] = useState<string | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const projects = useProjects();
  const { current: project, count } = projects;
  const list = project !== undefined && loadedFor === project ? loaded : LOADING_LIST;

  useEffect(() => {
    // The projects decide which list to show; until then, the list stays loading.
    if (project === undefined) return;
    const controller = new AbortController();
    listConversations(null, { signal: controller.signal, project }).then(
      (page) => {
        // Another project's chats go; a chat made here while this page loaded stays.
        dispatch({ type: 'only', projectId: project });
        dispatch({ type: 'first_page', page });
        setLoadedFor(project);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        dispatch({ type: 'only', projectId: project });
        dispatch({ type: 'first_page_failed', error });
        setLoadedFor(project);
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt, project]);

  const reload = useCallback(() => {
    dispatch({ type: 'reload' });
    setAttempt((current) => current + 1);
  }, []);

  const { nextCursor, loadingMore } = list;
  const loadMore = useCallback(() => {
    if (loadingMore || nextCursor === null) return;
    dispatch({ type: 'more' });
    listConversations(nextCursor, { project }).then(
      (page) => {
        dispatch({ type: 'next_page', page });
      },
      () => {
        dispatch({ type: 'next_page_failed' });
        setNotice('More chats could not be loaded. Try again.');
      },
    );
  }, [loadingMore, nextCursor, project]);

  const { items } = list;
  const find = useCallback(
    (id: string | null) => (id === null ? undefined : items.find((item) => item.id === id)),
    [items],
  );

  // Read through a ref, so `upsert` never changes: the chat screen loads the open chat again
  // whenever it does.
  const shownProject = useRef(project);
  useEffect(() => {
    shownProject.current = project;
  }, [project]);

  // A chat of another project isn't listed here: opened from a link, or moved elsewhere. Before
  // the project is known, the first page keeps only the right ones.
  const upsert = useCallback((conversation: Conversation) => {
    const shown = shownProject.current;
    dispatch(
      shown === undefined || conversation.projectId === shown
        ? { type: 'upsert', conversation }
        : { type: 'remove', id: conversation.id },
    );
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

  const remove = useCallback(
    async (conversation: Conversation) => {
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
      count(conversation.projectId, -1);
      return true;
    },
    [count],
  );

  // The chat leaves this list at once, and comes back if the server refuses.
  const move = useCallback(
    async (conversation: Conversation, projectId: string | null) => {
      if (projectId === conversation.projectId) return true;
      dispatch({ type: 'remove', id: conversation.id });
      setMoved(null);
      try {
        const saved = await updateConversation(conversation.id, { projectId });
        count(conversation.projectId, -1);
        count(projectId, 1);
        const to =
          projectId === null
            ? 'Personal'
            : (projects.projects.find((item) => item.id === projectId)?.name ?? 'the project');
        setMoved(`Moved “${titleOf(saved)}” to ${to}.`);
        return true;
      } catch {
        dispatch({ type: 'upsert', conversation });
        setNotice('The chat could not be moved. Try again.');
        return false;
      }
    },
    [count, projects.projects],
  );

  const dismissNotice = useCallback(() => {
    setNotice(null);
  }, []);

  const dismissMoved = useCallback(() => {
    setMoved(null);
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
      move,
      moved,
      dismissMoved,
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
      move,
      moved,
      dismissMoved,
    ],
  );

  return <ConversationsContext value={value}>{children}</ConversationsContext>;
}

export function useConversations(): ConversationsContextValue {
  const value = useContext(ConversationsContext);
  if (!value) throw new Error('useConversations must be used inside ConversationsProvider');
  return value;
}
