// @vitest-environment happy-dom
import type {
  Conversation,
  ConversationSearch,
  DocumentItem,
  MemoryItem,
  MemoryList,
} from '@nexus/shared';
import { SNIPPET_MATCH_END, SNIPPET_MATCH_START } from '@nexus/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette, Keys } from '@/components/shell/command-palette';
import { ShortcutsDialog } from '@/components/shell/shortcuts-dialog';
import type * as MemoriesModule from '@/lib/memories';

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const conversations = vi.hoisted(() => ({ items: [] as Conversation[] }));
vi.mock('@/components/conversations/conversations-provider', () => ({
  useConversations: () => ({ list: { items: conversations.items } }),
}));

type Library =
  { status: 'loading' | 'failed' | 'idle' } | { status: 'ready'; documents: DocumentItem[] };
const documents = vi.hoisted((): { library: Library; load: () => void } => ({
  library: { status: 'loading' },
  load: vi.fn(),
}));
vi.mock('@/components/documents/documents-provider', () => ({
  useDocuments: () => documents,
}));

const chatApi = vi.hoisted(() => ({ searchConversations: vi.fn() }));
vi.mock('@/lib/chat/api', () => chatApi);

const memoriesApi = vi.hoisted(() => ({ fetchMemories: vi.fn() }));
vi.mock('@/lib/memories', async (importOriginal) => ({
  ...(await importOriginal<typeof MemoriesModule>()),
  ...memoriesApi,
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const chat = (n: number, title: string): Conversation => ({
  id: id(n),
  title,
  pinned: false,
  archived: false,
  projectId: null,
  modelPreference: null,
  createdAt: '2026-12-10T08:00:00.000Z',
  updatedAt: `2026-12-1${String(n)}T08:00:00.000Z`,
});
const HANDBOOK: DocumentItem = {
  id: id(101),
  title: 'Tide handbook',
  filename: 'tide.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 4_096,
  status: 'ready',
  error: null,
  pageCount: 3,
  chunkCount: 3,
  tokenCount: 900,
  language: 'en',
  flaggedChunks: 0,
  createdAt: '2026-12-13T04:00:00.000Z',
  updatedAt: '2026-12-13T04:00:00.000Z',
};
const SAILING: MemoryItem = {
  id: id(201),
  kind: 'preference',
  content: 'Checks the tide before sailing',
  pinned: false,
  createdAt: '2026-12-10T08:00:00.000Z',
  lastUsedAt: null,
  uses: 0,
  expiresAt: null,
};
const FOUND: ConversationSearch = {
  items: [
    {
      conversation: chat(7, 'Tide times'),
      snippet: `the high ${SNIPPET_MATCH_START}tide${SNIPPET_MATCH_END} at noon`,
    },
  ],
};

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const onOpenChange = vi.fn();
const onShowShortcuts = vi.fn();

function renderPalette() {
  return render(
    <CommandPalette open onOpenChange={onOpenChange} onShowShortcuts={onShowShortcuts} />,
  );
}

const box = () => screen.getByRole('combobox', { name: 'Search' });
const options = () => screen.getAllByRole('option');
const active = () => {
  const activeId = box().getAttribute('aria-activedescendant');
  return activeId === null ? null : document.getElementById(activeId);
};
const type = (value: string) => {
  fireEvent.change(box(), { target: { value } });
};
const key = (name: string) => {
  fireEvent.keyDown(box(), { key: name });
};
const group = (name: string) => screen.getByRole('group', { name });

beforeEach(() => {
  conversations.items = [chat(1, 'Packing list'), chat(2, 'Trip budget')];
  documents.library = { status: 'ready', documents: [HANDBOOK] };
  chatApi.searchConversations.mockResolvedValue(FOUND);
  memoriesApi.fetchMemories.mockResolvedValue({
    memories: [SAILING],
    limit: 500,
  } satisfies MemoryList);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('CommandPalette', () => {
  it('opens on the pages and the latest chats, with the first chosen', async () => {
    renderPalette();

    expect(screen.getByRole('dialog', { name: 'Search' })).toBeTruthy();
    expect(box().getAttribute('aria-expanded')).toBe('true');
    expect(box().getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(document.activeElement).toBe(box());
    expect(within(group('Go to')).getAllByRole('option')[0]?.textContent).toContain('New chat');
    expect(
      within(group('Recent chats'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Trip budget', 'Packing list']);
    expect(active()?.textContent).toContain('New chat');
    expect(active()?.getAttribute('aria-selected')).toBe('true');
    // The library loads when the palette opens, and so do the memories.
    expect(documents.load).toHaveBeenCalled();
    await waitFor(() => {
      expect(memoriesApi.fetchMemories).toHaveBeenCalledTimes(1);
    });
    // Nothing is typed, so the chats aren't searched, even after the pause.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(chatApi.searchConversations).not.toHaveBeenCalled();
  });

  it('finds chats, documents and memories for what is typed', async () => {
    renderPalette();
    type('tide');

    const chats = await screen.findByRole('group', { name: 'Chats' });
    expect(chatApi.searchConversations).toHaveBeenCalledTimes(1);
    expect(chatApi.searchConversations).toHaveBeenCalledWith('tide', {
      signal: expect.any(AbortSignal) as AbortSignal,
      limit: 6,
    });
    const found = within(chats).getByRole('option');
    expect(found.textContent).toContain('Tide times');
    expect(within(found).getByText('tide').tagName).toBe('MARK');
    expect(within(group('Documents')).getByRole('option').textContent).toContain('Tide handbook');
    const remembered = within(group('Memories')).getByRole('option');
    expect(remembered.textContent).toContain('Checks the tide before sailing');
    expect(remembered.textContent).toContain('Preference');
    expect(screen.queryByRole('group', { name: 'Recent chats' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('3 results.');
  });

  it('searches once typing pauses, for the latest words only', async () => {
    renderPalette();
    type('t');
    type('ti');
    type('tide');
    await screen.findByRole('group', { name: 'Chats' });
    expect(chatApi.searchConversations).toHaveBeenCalledTimes(1);
    expect(chatApi.searchConversations).toHaveBeenCalledWith('tide', expect.anything());
  });

  it('shows no results for words that are no longer typed', async () => {
    const slow = deferred<ConversationSearch>();
    chatApi.searchConversations.mockReturnValueOnce(slow.promise).mockResolvedValue({
      items: [],
    });
    renderPalette();
    type('tide');
    await waitFor(() => {
      expect(chatApi.searchConversations).toHaveBeenCalledTimes(1);
    });
    type('harbour');
    await act(async () => {
      slow.resolve(FOUND);
      await slow.promise;
    });
    expect(screen.queryByText('Tide times')).toBeNull();
    await waitFor(() => {
      expect(chatApi.searchConversations).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('Nothing matches “harbour”.')).toBeTruthy();
    expect(screen.queryByText('Tide times')).toBeNull();
  });

  it('moves through the items with the arrow keys, wrapping, and opens one with Enter', async () => {
    renderPalette();
    const all = options();
    key('ArrowDown');
    expect(active()).toBe(all[1]);
    expect(all[0]?.getAttribute('aria-selected')).toBe('false');
    key('ArrowUp');
    key('ArrowUp');
    expect(active()).toBe(all.at(-1));
    expect(active()?.textContent).toBe('Packing list');

    key('Enter');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(router.push).toHaveBeenCalledWith(`/chat?id=${id(1)}`);
    await waitFor(() => {
      expect(memoriesApi.fetchMemories).toHaveBeenCalled();
    });
  });

  it('starts at the first item again when the words change', async () => {
    renderPalette();
    // Up from the top wraps to the end: the two chats, the shortcuts, then Settings.
    for (let step = 0; step < 4; step += 1) key('ArrowUp');
    expect(active()?.textContent).toBe('Settings');
    // Settings is still listed for "s", but the choice starts again at the top.
    type('s');
    expect(screen.getByRole('option', { name: 'Settings' })).toBeTruthy();
    expect(active()?.textContent).toContain('New chat');
    await screen.findByRole('group', { name: 'Chats' });
  });

  it('chooses the first item when the chosen one leaves the list', () => {
    const { rerender } = renderPalette();
    key('ArrowUp');
    expect(active()?.textContent).toBe('Packing list');
    conversations.items = [chat(2, 'Trip budget')];
    rerender(<CommandPalette open onOpenChange={onOpenChange} onShowShortcuts={onShowShortcuts} />);
    expect(screen.queryByText('Packing list')).toBeNull();
    expect(active()?.textContent).toContain('New chat');
  });

  it('counts what is listed while the chats are still being searched', async () => {
    chatApi.searchConversations.mockReturnValue(new Promise(() => undefined));
    renderPalette();
    type('tide');
    await screen.findByRole('group', { name: 'Memories' });
    expect(screen.getByRole('status').textContent).toBe('2 results, still searching chats.');
  });

  it('opens what is pointed at and clicked, keeping the focus in the box', async () => {
    renderPalette();
    type('tide');
    // The chat found comes first, and is chosen until something else is pointed at.
    await screen.findByRole('group', { name: 'Chats' });
    const handbook = screen.getByRole('option', { name: /Tide handbook/ });
    expect(active()).not.toBe(handbook);
    fireEvent.mouseMove(handbook);
    expect(active()).toBe(handbook);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    handbook.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.click(handbook);
    expect(router.push).toHaveBeenCalledWith(`/knowledge?document=${id(101)}`);

    fireEvent.click(screen.getByRole('option', { name: /Checks the tide/ }));
    expect(router.push).toHaveBeenLastCalledWith('/memory?q=tide');
  });

  it('opens the shortcuts instead of a page', () => {
    renderPalette();
    type('shortcuts');
    expect(options().map((option) => option.textContent)).toEqual(['Keyboard shortcuts']);
    key('Enter');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onShowShortcuts).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('shows the new chat’s shortcut beside it', () => {
    renderPalette();
    const newChat = screen.getByRole('option', { name: /New chat/ });
    expect(
      Array.from(newChat.querySelectorAll('kbd')).map((element) => element.textContent),
    ).toEqual(['Ctrl', 'Shift', 'O']);
  });

  it('says when nothing matches, and Enter then does nothing', async () => {
    chatApi.searchConversations.mockResolvedValue({ items: [] });
    renderPalette();
    type('zebra');
    expect(screen.getByRole('status').textContent).toBe('Searching…');
    expect(await screen.findByText('Nothing matches “zebra”.')).toBeTruthy();
    expect(screen.queryByRole('option')).toBeNull();
    expect(box().getAttribute('aria-activedescendant')).toBeNull();
    key('Enter');
    expect(router.push).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('says what couldn’t be searched, and still lists the rest', async () => {
    chatApi.searchConversations.mockRejectedValue(new Error('offline'));
    memoriesApi.fetchMemories.mockRejectedValue(new Error('offline'));
    documents.library = { status: 'failed' };
    renderPalette();
    type('settings');

    const alert = await screen.findByRole('alert');
    await waitFor(() => {
      expect(alert.textContent).toBe(
        'Chats couldn’t be searched. Documents couldn’t be loaded. Memories couldn’t be loaded.',
      );
    });
    expect(options().map((option) => option.textContent)).toEqual(['Settings']);
  });

  it('says nothing has failed before anything is typed', async () => {
    memoriesApi.fetchMemories.mockRejectedValue(new Error('offline'));
    documents.library = { status: 'failed' };
    renderPalette();
    await waitFor(() => {
      expect(memoriesApi.fetchMemories).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the count to itself while results are listed', async () => {
    renderPalette();
    type('tide');
    await screen.findByRole('group', { name: 'Chats' });
    expect(screen.getByRole('status').className).toContain('sr-only');
  });

  it('stops its requests when it closes', async () => {
    const pending = deferred<MemoryList>();
    memoriesApi.fetchMemories.mockReturnValue(pending.promise);
    chatApi.searchConversations.mockReturnValue(new Promise(() => undefined));
    const { unmount } = renderPalette();
    type('tide');
    await waitFor(() => {
      expect(chatApi.searchConversations).toHaveBeenCalled();
    });
    const memorySignal = (memoriesApi.fetchMemories.mock.calls[0]?.[0] as { signal: AbortSignal })
      .signal;
    const searchSignal = (chatApi.searchConversations.mock.calls[0]?.[1] as { signal: AbortSignal })
      .signal;
    unmount();
    expect(memorySignal.aborted).toBe(true);
    expect(searchSignal.aborted).toBe(true);
  });
});

describe('focus', () => {
  it('goes back where it was when the palette closes', async () => {
    const outside = document.createElement('textarea');
    document.body.append(outside);
    outside.focus();
    const { rerender } = renderPalette();
    await waitFor(() => {
      expect(document.activeElement).toBe(box());
    });
    rerender(
      <CommandPalette open={false} onOpenChange={onOpenChange} onShowShortcuts={onShowShortcuts} />,
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(outside);
    });
    outside.remove();
  });

  it('goes back where it was when the shortcuts close', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    const { rerender } = render(<ShortcutsDialog open onOpenChange={vi.fn()} />);
    await waitFor(() => {
      expect(document.activeElement).not.toBe(outside);
    });
    rerender(<ShortcutsDialog open={false} onOpenChange={vi.fn()} />);
    await waitFor(() => {
      expect(document.activeElement).toBe(outside);
    });
    outside.remove();
  });
});

describe('Keys', () => {
  it('writes Ctrl as ⌘ on a Mac', () => {
    const agent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)');
    const { container } = render(<Keys keys={['mod', 'Shift', 'O']} />);
    expect(Array.from(container.querySelectorAll('kbd')).map((k) => k.textContent)).toEqual([
      '⌘',
      '⇧',
      'O',
    ]);
    agent.mockRestore();
  });
});

describe('ShortcutsDialog', () => {
  it('lists the shortcuts, anywhere and in the message box', () => {
    render(<ShortcutsDialog open onOpenChange={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const anywhere = within(dialog).getByRole('region', { name: 'Anywhere' });
    expect(within(anywhere).getByText('Start a new chat')).toBeTruthy();
    expect(within(anywhere).getByText(/^Search chats/)).toBeTruthy();
    const box = within(dialog).getByRole('region', { name: 'In the message box' });
    expect(within(box).getByText('Stop the answer being written')).toBeTruthy();
    expect(within(box).getByText('Edit your last message, when the box is empty')).toBeTruthy();
  });
});
