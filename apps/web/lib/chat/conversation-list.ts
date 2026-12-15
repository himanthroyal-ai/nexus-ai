import {
  SNIPPET_MATCH_END,
  SNIPPET_MATCH_START,
  type Conversation,
  type ConversationPage,
} from '@nexus/shared';

/** The sidebar's conversations, as far as they are loaded. */
export interface ConversationListState {
  /** `loading` and `failed` describe the first page. */
  readonly status: 'loading' | 'ready' | 'failed';
  /** In sidebar order (see sidebarOrder). */
  readonly items: readonly Conversation[];
  /** Where the next page starts; null once every conversation is loaded. */
  readonly nextCursor: string | null;
  readonly loadingMore: boolean;
  /** Why the first page failed, for its trace id and the words; set only while `failed`. */
  readonly error?: unknown;
}

/** What this screen changed or learned about a conversation. */
export type ConversationChanges = Partial<
  Pick<Conversation, 'title' | 'pinned' | 'updatedAt' | 'modelPreference'>
>;

export type ConversationListAction =
  | { readonly type: 'reload' }
  | { readonly type: 'first_page'; readonly page: ConversationPage }
  | { readonly type: 'first_page_failed'; readonly error?: unknown }
  | { readonly type: 'more' }
  | { readonly type: 'next_page'; readonly page: ConversationPage }
  | { readonly type: 'next_page_failed' }
  /** A conversation this screen created, opened or saved: the server's copy. */
  | { readonly type: 'upsert'; readonly conversation: Conversation }
  | { readonly type: 'change'; readonly id: string; readonly changes: ConversationChanges }
  | { readonly type: 'remove'; readonly id: string }
  /** Keeps only one project's chats (null: Personal's), before that project's first page. */
  | { readonly type: 'only'; readonly projectId: string | null };

export const LOADING_LIST: ConversationListState = {
  status: 'loading',
  items: [],
  nextCursor: null,
  loadingMore: false,
};

/** Pinned first, then the most recently active: the order the API pages in. */
export function sidebarOrder(a: Conversation, b: Conversation): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

/** Adds a page; a conversation already listed keeps this screen's copy, which is newer. */
function addPage(items: readonly Conversation[], page: readonly Conversation[]): Conversation[] {
  const known = new Set(items.map((conversation) => conversation.id));
  return [...items, ...page.filter((conversation) => !known.has(conversation.id))].sort(
    sidebarOrder,
  );
}

/**
 * Whether a conversation belongs among those loaded: not when it would sort after the last
 * loaded one while more pages remain, or it would show up twice when they load.
 */
function inLoadedRange(state: ConversationListState, conversation: Conversation): boolean {
  const last = state.items.at(-1);
  return state.nextCursor === null || !last || sidebarOrder(conversation, last) < 0;
}

export function conversationListReducer(
  state: ConversationListState,
  action: ConversationListAction,
): ConversationListState {
  switch (action.type) {
    case 'reload':
      return LOADING_LIST;
    case 'first_page':
      return {
        status: 'ready',
        items: addPage(state.items, action.page.items),
        nextCursor: action.page.nextCursor,
        loadingMore: false,
      };
    case 'first_page_failed':
      return { ...state, status: 'failed', error: action.error };
    case 'more':
      return { ...state, loadingMore: true };
    case 'next_page':
      return {
        ...state,
        items: addPage(state.items, action.page.items),
        nextCursor: action.page.nextCursor,
        loadingMore: false,
      };
    case 'next_page_failed':
      return { ...state, loadingMore: false };
    case 'upsert': {
      const { conversation } = action;
      const others = state.items.filter((item) => item.id !== conversation.id);
      const listed = others.length !== state.items.length;
      if (!listed && !inLoadedRange(state, conversation)) return state;
      return { ...state, items: [...others, conversation].sort(sidebarOrder) };
    }
    case 'change': {
      if (!state.items.some((item) => item.id === action.id)) return state;
      const items = state.items.map((item) =>
        item.id === action.id ? { ...item, ...action.changes } : item,
      );
      return { ...state, items: items.sort(sidebarOrder) };
    }
    case 'remove':
      return { ...state, items: state.items.filter((item) => item.id !== action.id) };
    case 'only':
      return {
        ...state,
        items: state.items.filter((item) => item.projectId === action.projectId),
      };
  }
}

export type GroupLabel = 'Pinned' | 'Today' | 'Yesterday' | 'Previous 7 days' | 'Older';

export interface ConversationGroup {
  readonly label: GroupLabel;
  readonly items: readonly Conversation[];
}

const GROUP_ORDER: readonly GroupLabel[] = [
  'Pinned',
  'Today',
  'Yesterday',
  'Previous 7 days',
  'Older',
];

/** Sidebar sections: pinned, then by the day of their last activity, in local time. */
export function groupConversations(items: readonly Conversation[], now: Date): ConversationGroup[] {
  const startOfDay = (daysAgo: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  const today = startOfDay(0);
  const yesterday = startOfDay(1);
  const lastWeek = startOfDay(7);

  const groups = new Map<GroupLabel, Conversation[]>();
  for (const conversation of items) {
    const time = Date.parse(conversation.updatedAt);
    const label: GroupLabel = conversation.pinned
      ? 'Pinned'
      : time >= today
        ? 'Today'
        : time >= yesterday
          ? 'Yesterday'
          : time >= lastWeek
            ? 'Previous 7 days'
            : 'Older';
    const group = groups.get(label);
    if (group) group.push(conversation);
    else groups.set(label, [conversation]);
  }
  return GROUP_ORDER.flatMap((label) => {
    const group = groups.get(label);
    return group ? [{ label, items: group }] : [];
  });
}

/** A search snippet as plain text pieces, the matched words flagged. */
export function snippetParts(snippet: string): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let rest = snippet;
  while (rest !== '') {
    const start = rest.indexOf(SNIPPET_MATCH_START);
    const end = start === -1 ? -1 : rest.indexOf(SNIPPET_MATCH_END, start + 1);
    if (start === -1 || end === -1) {
      parts.push({ text: rest, match: false });
      break;
    }
    if (start > 0) parts.push({ text: rest.slice(0, start), match: false });
    if (end > start + 1) parts.push({ text: rest.slice(start + 1, end), match: true });
    rest = rest.slice(end + 1);
  }
  // A stray marker (in the message itself) is dropped rather than shown.
  return parts
    .map((part) => ({ ...part, text: part.text.replaceAll(/[]/g, '') }))
    .filter((part) => part.text !== '');
}

/** What the sidebar calls a conversation that has no title yet. */
export const UNTITLED = 'New chat';

export const titleOf = (conversation: Conversation): string =>
  conversation.title === '' ? UNTITLED : conversation.title;
