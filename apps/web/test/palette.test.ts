import type { Conversation, DocumentItem, MemoryItem } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  DESTINATIONS,
  isApple,
  keyLabel,
  PALETTE_LIMITS,
  paletteItems,
  queryWords,
  SHORTCUTS,
  stepItem,
  type PaletteInput,
} from '@/lib/palette';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const chat = (n: number, title: string, fields: Partial<Conversation> = {}): Conversation => ({
  id: id(n),
  title,
  pinned: false,
  archived: false,
  projectId: null,
  modelPreference: null,
  createdAt: '2026-12-10T08:00:00.000Z',
  updatedAt: `2026-12-1${String(n % 10)}T08:00:00.000Z`,
  ...fields,
});

const doc = (n: number, title: string, fields: Partial<DocumentItem> = {}): DocumentItem => ({
  id: id(100 + n),
  title,
  filename: `${title}.pdf`,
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
  ...fields,
});

const memory = (n: number, content: string, kind: MemoryItem['kind'] = 'fact'): MemoryItem => ({
  id: id(200 + n),
  kind,
  content,
  pinned: false,
  createdAt: '2026-12-10T08:00:00.000Z',
  lastUsedAt: null,
  uses: 0,
  expiresAt: null,
});

const input = (fields: Partial<PaletteInput>): PaletteInput => ({
  query: '',
  recent: [],
  chats: null,
  documents: null,
  memories: null,
  ...fields,
});

const ids = (items: ReturnType<typeof paletteItems>) => items.map((item) => item.id);

describe('paletteItems', () => {
  it('lists every page and the latest chats before anything is typed', () => {
    const items = paletteItems(
      input({
        recent: [
          chat(1, 'Oldest'),
          chat(5, 'Newest'),
          chat(3, 'Archived', { archived: true }),
          chat(2, 'Second'),
          chat(4, ''),
        ],
        // Search results and the rest are for a query; none is typed.
        chats: [{ conversation: chat(9, 'Found'), snippet: null }],
        documents: [doc(1, 'handbook')],
        memories: [memory(1, 'Has a dog')],
      }),
    );

    expect(ids(items.filter((item) => item.group === 'go'))).toEqual(
      DESTINATIONS.map((destination) => `go:${destination.id}`),
    );
    const recent = items.filter((item) => item.group === 'recent');
    expect(recent.map((item) => item.label)).toEqual(['Newest', 'New chat', 'Second', 'Oldest']);
    expect(recent[0]?.target).toEqual({ kind: 'page', href: `/chat?id=${id(5)}` });
    expect(items.some((item) => ['chats', 'documents', 'memories'].includes(item.group))).toBe(
      false,
    );
  });

  it('keeps the recent chats to the latest few', () => {
    const recent = Array.from({ length: 9 }, (_, n) => chat(n + 1, `Chat ${String(n + 1)}`));
    const items = paletteItems(input({ recent }));
    expect(items.filter((item) => item.group === 'recent')).toHaveLength(PALETTE_LIMITS.recent);
    expect(items.find((item) => item.group === 'recent')?.label).toBe('Chat 9');
  });

  it('finds pages by their name and other words for them, every word', () => {
    const labels = (query: string) =>
      paletteItems(input({ query }))
        .filter((item) => item.group === 'go')
        .map((item) => item.label);

    expect(labels('sett')).toEqual(['Settings']);
    expect(labels('TWO-FACTOR')).toEqual(['Settings']);
    expect(labels('pdf')).toEqual(['Knowledge']);
    expect(labels('keys')).toEqual(['Keyboard shortcuts']);
    expect(labels('new chat')).toEqual(['New chat']);
    expect(labels('new zebra')).toEqual([]);
  });

  it('gives the new chat its shortcut, and the shortcuts their dialog', () => {
    const items = paletteItems(input({}));
    expect(items.find((item) => item.id === 'go:new-chat')).toMatchObject({
      target: { kind: 'page', href: '/chat' },
      shortcut: ['mod', 'Shift', 'O'],
    });
    expect(items.find((item) => item.id === 'go:shortcuts')?.target).toEqual({
      kind: 'shortcuts',
    });
    expect(items.find((item) => item.id === 'go:usage')?.shortcut).toBeNull();
  });

  it('lists chats, ready documents and memories for what is typed, a few of each', () => {
    const items = paletteItems(
      input({
        query: '  Tide ',
        recent: [chat(1, 'Tide notes')],
        chats: Array.from({ length: 9 }, (_, n) => ({
          conversation: chat(n + 10, `Tides ${String(n)}`),
          snippet: n === 0 ? 'the high tide' : null,
        })),
        documents: [
          doc(1, 'Tide tables'),
          doc(2, 'tide draft', { status: 'embedding' }),
          doc(3, 'Harbour map'),
          ...Array.from({ length: 6 }, (_, n) => doc(10 + n, `tide ${String(n)}`)),
        ],
        memories: [
          memory(1, 'Checks the tide before sailing', 'preference'),
          memory(2, 'Lives by the sea'),
        ],
      }),
    );

    expect(items.some((item) => item.group === 'recent')).toBe(false);
    const chats = items.filter((item) => item.group === 'chats');
    expect(chats).toHaveLength(PALETTE_LIMITS.chats);
    expect(chats[0]).toMatchObject({
      label: 'Tides 0',
      snippet: 'the high tide',
      target: { kind: 'page', href: `/chat?id=${id(10)}` },
    });

    const documents = items.filter((item) => item.group === 'documents');
    expect(documents).toHaveLength(PALETTE_LIMITS.documents);
    expect(documents[0]).toMatchObject({
      label: 'Tide tables',
      target: { kind: 'page', href: `/knowledge?document=${id(101)}` },
    });
    expect(documents.some((item) => item.label === 'tide draft')).toBe(false);

    expect(items.filter((item) => item.group === 'memories')).toEqual([
      expect.objectContaining({
        label: 'Checks the tide before sailing',
        detail: 'Preference',
        target: { kind: 'page', href: '/memory?q=Tide' },
      }),
    ]);
    // Groups come in order, and every item is unique.
    expect([...new Set(items.map((item) => item.group))]).toEqual([
      'chats',
      'documents',
      'memories',
    ]);
    expect(new Set(ids(items)).size).toBe(items.length);
  });

  it('keeps the memories to a few', () => {
    const memories = Array.from({ length: 8 }, (_, n) => memory(n, `Sails on day ${String(n)}`));
    const items = paletteItems(input({ query: 'sails', memories }));
    expect(items.filter((item) => item.group === 'memories')).toHaveLength(PALETTE_LIMITS.memories);
  });

  it('keeps the memory search words in the address, encoded', () => {
    const items = paletteItems(
      input({ query: 'café & co', memories: [memory(1, 'Likes the Café & Co bakery')] }),
    );
    expect(items.find((item) => item.group === 'memories')?.target).toEqual({
      kind: 'page',
      href: '/memory?q=caf%C3%A9%20%26%20co',
    });
  });

  it('lists nothing more while the chats, documents and memories are still loading', () => {
    expect(paletteItems(input({ query: 'zebra' }))).toEqual([]);
  });

  it('keeps a chat in the recent chats and the search apart', () => {
    const same = chat(1, 'Tide notes');
    const empty = paletteItems(input({ recent: [same] }));
    const typed = paletteItems(
      input({ query: 'tide', recent: [same], chats: [{ conversation: same, snippet: null }] }),
    );
    expect(empty.find((item) => item.group === 'recent')?.id).toBe(`recent:${same.id}`);
    expect(typed.find((item) => item.group === 'chats')?.id).toBe(`chats:${same.id}`);
  });
});

describe('queryWords', () => {
  it('splits what is typed into lower-case words', () => {
    expect(queryWords('  Tide   TABLES\n')).toEqual(['tide', 'tables']);
    expect(queryWords('   ')).toEqual([]);
  });
});

describe('stepItem', () => {
  const items = paletteItems(input({}));
  const first = items[0]?.id ?? '';
  const second = items[1]?.id ?? '';
  const last = items.at(-1)?.id ?? '';

  it('moves down and up, wrapping around at either end', () => {
    expect(stepItem(items, first, 1)).toBe(second);
    expect(stepItem(items, second, -1)).toBe(first);
    expect(stepItem(items, last, 1)).toBe(first);
    expect(stepItem(items, first, -1)).toBe(last);
  });

  it('starts from the first going down and the last going up', () => {
    expect(stepItem(items, null, 1)).toBe(first);
    expect(stepItem(items, 'gone', -1)).toBe(last);
    expect(stepItem([], null, 1)).toBeNull();
  });
});

describe('keys', () => {
  it('writes Ctrl and Shift as a Mac does there, and other keys as they are', () => {
    expect(keyLabel('mod', false)).toBe('Ctrl');
    expect(keyLabel('mod', true)).toBe('⌘');
    expect(keyLabel('Shift', false)).toBe('Shift');
    expect(keyLabel('Shift', true)).toBe('⇧');
    expect(keyLabel('K', true)).toBe('K');
  });

  it('knows Apple’s systems by their user agent', () => {
    expect(isApple('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15')).toBe(true);
    expect(isApple('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(true);
    expect(isApple('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0')).toBe(false);
    expect(isApple('Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0')).toBe(false);
  });

  it('lists the palette and new-chat shortcuts with the message box’s', () => {
    const all = SHORTCUTS.flatMap((section) => section.keys.map((shortcut) => shortcut.keys));
    expect(all).toContainEqual(['mod', 'K']);
    expect(all).toContainEqual(['mod', 'Shift', 'O']);
    expect(all).toContainEqual(['Esc']);
    expect(all).toContainEqual(['↑']);
  });
});
