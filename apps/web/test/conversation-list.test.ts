import type { Conversation, ConversationPage } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  conversationListReducer,
  groupConversations,
  LOADING_LIST,
  sidebarOrder,
  snippetParts,
  titleOf,
  type ConversationListAction,
  type ConversationListState,
} from '@/lib/chat/conversation-list';

function conversation(n: number, fields: Partial<Conversation> = {}): Conversation {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    title: `Chat ${String(n)}`,
    pinned: false,
    archived: false,
    projectId: null,
    modelPreference: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: `2026-12-11T10:${String(n).padStart(2, '0')}:00.000Z`,
    ...fields,
  };
}

const page = (items: Conversation[], nextCursor: string | null = null): ConversationPage => ({
  items,
  nextCursor,
});

const run = (state: ConversationListState, ...actions: ConversationListAction[]) =>
  actions.reduce(conversationListReducer, state);

const titles = (state: ConversationListState) => state.items.map((item) => item.title);

describe('sidebarOrder', () => {
  it('puts pinned first, then the most recent, then the higher id', () => {
    const items = [
      conversation(1),
      conversation(2, { pinned: true }),
      conversation(3),
      conversation(4, { updatedAt: conversation(3).updatedAt }),
    ];
    expect(items.sort(sidebarOrder).map((item) => item.title)).toEqual([
      'Chat 2',
      'Chat 4',
      'Chat 3',
      'Chat 1',
    ]);
  });
});

describe('conversationListReducer', () => {
  it('loads the first page and then more, without duplicates', () => {
    const state = run(
      LOADING_LIST,
      { type: 'first_page', page: page([conversation(9), conversation(8)], 'c1') },
      { type: 'more' },
    );
    expect(state).toMatchObject({ status: 'ready', nextCursor: 'c1', loadingMore: true });

    const more = conversationListReducer(state, {
      type: 'next_page',
      page: page([conversation(8), conversation(7)]),
    });
    expect(titles(more)).toEqual(['Chat 9', 'Chat 8', 'Chat 7']);
    expect(more).toMatchObject({ nextCursor: null, loadingMore: false });
  });

  it('keeps a conversation the screen added while the first page loaded', () => {
    const created = conversation(20, { title: '' });
    const state = run(
      LOADING_LIST,
      { type: 'upsert', conversation: created },
      { type: 'first_page', page: page([conversation(9)]) },
    );
    expect(state.items.map((item) => item.id)).toEqual([created.id, conversation(9).id]);
  });

  it('reports a first page that failed, and starts over on reload', () => {
    const error = new Error('down');
    const failed = conversationListReducer(LOADING_LIST, { type: 'first_page_failed', error });
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe(error);
    expect(conversationListReducer(failed, { type: 'reload' })).toBe(LOADING_LIST);
  });

  it('moves a conversation with new activity or a new pin to its place', () => {
    const state = run(LOADING_LIST, {
      type: 'first_page',
      page: page([conversation(3), conversation(2), conversation(1)]),
    });
    const active = conversationListReducer(state, {
      type: 'change',
      id: conversation(1).id,
      changes: { updatedAt: '2026-12-11T11:00:00.000Z', title: 'Renamed' },
    });
    expect(titles(active)).toEqual(['Renamed', 'Chat 3', 'Chat 2']);

    const pinned = conversationListReducer(state, {
      type: 'change',
      id: conversation(2).id,
      changes: { pinned: true },
    });
    expect(titles(pinned)).toEqual(['Chat 2', 'Chat 3', 'Chat 1']);
  });

  it('ignores changes to a conversation it has not loaded', () => {
    const state = run(LOADING_LIST, { type: 'first_page', page: page([conversation(3)]) });
    expect(
      conversationListReducer(state, { type: 'change', id: 'elsewhere', changes: { title: 'x' } }),
    ).toBe(state);
  });

  it('adds a conversation only where the loaded pages reach', () => {
    const partial = run(LOADING_LIST, {
      type: 'first_page',
      page: page([conversation(30), conversation(29)], 'next'),
    });
    // Older than everything loaded while more pages remain: it comes with a later page.
    expect(
      conversationListReducer(partial, { type: 'upsert', conversation: conversation(5) }),
    ).toBe(partial);
    expect(
      titles(conversationListReducer(partial, { type: 'upsert', conversation: conversation(40) })),
    ).toEqual(['Chat 40', 'Chat 30', 'Chat 29']);

    const complete = run(LOADING_LIST, {
      type: 'first_page',
      page: page([conversation(30)]),
    });
    expect(
      titles(conversationListReducer(complete, { type: 'upsert', conversation: conversation(5) })),
    ).toEqual(['Chat 30', 'Chat 5']);
  });

  it("replaces a listed conversation with the server's copy, and removes one", () => {
    const state = run(LOADING_LIST, {
      type: 'first_page',
      page: page([conversation(2), conversation(1)]),
    });
    const saved = conversationListReducer(state, {
      type: 'upsert',
      conversation: conversation(1, { title: 'Saved', updatedAt: '2026-12-11T12:00:00.000Z' }),
    });
    expect(titles(saved)).toEqual(['Saved', 'Chat 2']);
    expect(
      titles(conversationListReducer(saved, { type: 'remove', id: conversation(2).id })),
    ).toEqual(['Saved']);
  });
});

describe('groupConversations', () => {
  it('groups by the local day of the last activity, pinned first', () => {
    const now = new Date(2026, 11, 11, 9, 30);
    const at = (daysAgo: number, hour: number) =>
      new Date(2026, 11, 11 - daysAgo, hour).toISOString();
    const groups = groupConversations(
      [
        conversation(1, { pinned: true, updatedAt: at(40, 12) }),
        conversation(2, { updatedAt: at(0, 0) }),
        conversation(3, { updatedAt: at(1, 23) }),
        conversation(4, { updatedAt: at(7, 0) }),
        conversation(5, { updatedAt: at(8, 23) }),
      ],
      now,
    );
    expect(groups.map((group) => [group.label, group.items.map((item) => item.title)])).toEqual([
      ['Pinned', ['Chat 1']],
      ['Today', ['Chat 2']],
      ['Yesterday', ['Chat 3']],
      ['Previous 7 days', ['Chat 4']],
      ['Older', ['Chat 5']],
    ]);
  });

  it('leaves out empty groups', () => {
    const now = new Date(2026, 11, 11, 9, 30);
    expect(
      groupConversations([conversation(1, { updatedAt: now.toISOString() })], now).map(
        (group) => group.label,
      ),
    ).toEqual(['Today']);
  });
});

describe('snippetParts', () => {
  it('flags the matched words', () => {
    expect(snippetParts('a weekend in Lisbon on a budget')).toEqual([
      { text: 'a weekend in ', match: false },
      { text: 'Lisbon', match: true },
      { text: ' on a ', match: false },
      { text: 'budget', match: true },
    ]);
  });

  it('drops stray markers', () => {
    expect(snippetParts('odd  text  here')).toEqual([{ text: 'odd  text  here', match: false }]);
    expect(snippetParts('')).toEqual([]);
  });
});

describe('titleOf', () => {
  it('names an untitled conversation', () => {
    expect(titleOf(conversation(1, { title: '' }))).toBe('New chat');
    expect(titleOf(conversation(1))).toBe('Chat 1');
  });
});
