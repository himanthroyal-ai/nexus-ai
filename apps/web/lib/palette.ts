import type {
  Conversation,
  ConversationSearchResult,
  DocumentItem,
  MemoryItem,
} from '@nexus/shared';
import { titleOf } from './chat/conversation-list';
import { MEMORY_KIND_LABEL, searchMemories } from './memories';

/*
 * The search palette (Ctrl/⌘ + K): what it lists for what has been typed. The screen is
 * components/shell/command-palette.tsx; this file decides the items, so it can be tested alone.
 */

/** The most of each kind the palette shows. */
export const PALETTE_LIMITS = { chats: 6, recent: 5, documents: 5, memories: 5 } as const;

/** The palette's groups, in the order they are shown. */
export const PALETTE_GROUPS = ['go', 'recent', 'chats', 'documents', 'memories'] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];

export const GROUP_TITLE: Readonly<Record<PaletteGroup, string>> = {
  go: 'Go to',
  recent: 'Recent chats',
  chats: 'Chats',
  documents: 'Documents',
  memories: 'Memories',
};

/** A key of a shortcut, as written; `mod` is Ctrl, or ⌘ on a Mac, and Shift is ⇧ there. */
export type ShortcutKey = string;

export type PaletteTarget =
  { readonly kind: 'page'; readonly href: string } | { readonly kind: 'shortcuts' };

export interface PaletteItem {
  /** Unique within the palette's items. */
  readonly id: string;
  readonly group: PaletteGroup;
  readonly label: string;
  /** A second line: a chat's matched words, a memory's kind. */
  readonly detail: string | null;
  /** A chat's search snippet, with its matched words marked (see snippetParts). */
  readonly snippet: string | null;
  readonly target: PaletteTarget;
  readonly shortcut: readonly ShortcutKey[] | null;
}

interface Destination {
  readonly id: string;
  readonly label: string;
  /** More words that find it. */
  readonly words: string;
  readonly target: PaletteTarget;
  readonly shortcut?: readonly ShortcutKey[];
}

/** The pages and actions, in the sidebar's order. */
export const DESTINATIONS: readonly Destination[] = [
  {
    id: 'new-chat',
    label: 'New chat',
    words: 'start write ask message compose conversation',
    target: { kind: 'page', href: '/chat' },
    shortcut: ['mod', 'Shift', 'O'],
  },
  { id: 'overview', label: 'Overview', words: 'home dashboard start', target: page('/') },
  {
    id: 'knowledge',
    label: 'Knowledge',
    words: 'documents files upload pdf knowledge bases library',
    target: page('/knowledge'),
  },
  { id: 'memory', label: 'Memory', words: 'memories remember forget', target: page('/memory') },
  {
    id: 'usage',
    label: 'Usage',
    words: 'limits quota tokens messages searches today history',
    target: page('/usage'),
  },
  {
    id: 'settings',
    label: 'Settings',
    words:
      'profile account personalization models theme security two-factor devices sign out ' +
      'download data delete',
    target: page('/settings'),
  },
  {
    id: 'shortcuts',
    label: 'Keyboard shortcuts',
    words: 'keys keyboard hotkeys help',
    target: { kind: 'shortcuts' },
  },
];

function page(href: string): PaletteTarget {
  return { kind: 'page', href };
}

/** The words of what was typed, in lower case. */
export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function hasEvery(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return words.every((word) => lower.includes(word));
}

export interface PaletteInput {
  readonly query: string;
  /** The chat list's chats, for "Recent chats" before anything is typed. */
  readonly recent: readonly Conversation[];
  /** The server's chat search for this query; null while it runs or when it failed. */
  readonly chats: readonly ConversationSearchResult[] | null;
  /** null: not loaded (yet). */
  readonly documents: readonly DocumentItem[] | null;
  readonly memories: readonly MemoryItem[] | null;
}

/** What the palette lists, group by group, in order. */
export function paletteItems({
  query,
  recent,
  chats,
  documents,
  memories,
}: PaletteInput): PaletteItem[] {
  const words = queryWords(query);
  const destinations = DESTINATIONS.filter(
    (destination) =>
      words.length === 0 || hasEvery(`${destination.label} ${destination.words}`, words),
  ).map((destination): PaletteItem => ({
    id: `go:${destination.id}`,
    group: 'go',
    label: destination.label,
    detail: null,
    snippet: null,
    target: destination.target,
    shortcut: destination.shortcut ?? null,
  }));

  if (words.length === 0) {
    const latest = recent
      .filter((conversation) => !conversation.archived)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, PALETTE_LIMITS.recent);
    return [
      ...destinations,
      ...latest.map((conversation) => chatItem('recent', conversation, null)),
    ];
  }

  const text = query.trim();
  return [
    ...destinations,
    ...(chats ?? [])
      .slice(0, PALETTE_LIMITS.chats)
      .map(({ conversation, snippet }) => chatItem('chats', conversation, snippet)),
    ...(documents ?? [])
      .filter((document) => document.status === 'ready' && hasEvery(document.title, words))
      .slice(0, PALETTE_LIMITS.documents)
      .map((document): PaletteItem => ({
        id: `documents:${document.id}`,
        group: 'documents',
        label: document.title,
        detail: null,
        snippet: null,
        target: page(`/knowledge?document=${encodeURIComponent(document.id)}`),
        shortcut: null,
      })),
    ...searchMemories(memories ?? [], text)
      .slice(0, PALETTE_LIMITS.memories)
      .map((memory): PaletteItem => ({
        id: `memories:${memory.id}`,
        group: 'memories',
        label: memory.content,
        detail: MEMORY_KIND_LABEL[memory.kind],
        snippet: null,
        // The memory page opens searching for the same words, so this memory is among the few.
        target: page(`/memory?q=${encodeURIComponent(text)}`),
        shortcut: null,
      })),
  ];
}

function chatItem(
  group: 'recent' | 'chats',
  conversation: Conversation,
  snippet: string | null,
): PaletteItem {
  return {
    id: `${group}:${conversation.id}`,
    group,
    label: titleOf(conversation),
    detail: null,
    snippet,
    target: page(`/chat?id=${encodeURIComponent(conversation.id)}`),
    shortcut: null,
  };
}

/** The item `step` places from `from`, wrapping around; the first when `from` isn't listed. */
export function stepItem(
  items: readonly PaletteItem[],
  from: string | null,
  step: 1 | -1,
): string | null {
  if (items.length === 0) return null;
  const at = items.findIndex((item) => item.id === from);
  if (at === -1) return (step === 1 ? items[0] : items.at(-1))?.id ?? null;
  return items[(at + step + items.length) % items.length]?.id ?? null;
}

/** How a key is written on this keyboard. */
export function keyLabel(key: ShortcutKey, mac: boolean): string {
  if (key === 'mod') return mac ? '⌘' : 'Ctrl';
  if (key === 'Shift') return mac ? '⇧' : 'Shift';
  return key;
}

/** Whether this browser runs on Apple's systems, whose shortcuts use ⌘ for Ctrl. */
export function isApple(userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(userAgent);
}

export interface Shortcut {
  readonly keys: readonly ShortcutKey[];
  readonly does: string;
}

/** Every shortcut, as the shortcuts dialog lists them. */
export const SHORTCUTS: readonly { readonly where: string; readonly keys: readonly Shortcut[] }[] =
  [
    {
      where: 'Anywhere',
      keys: [
        { keys: ['mod', 'K'], does: 'Search chats, documents and memories, or go to a page' },
        { keys: ['mod', 'Shift', 'O'], does: 'Start a new chat' },
        { keys: ['mod', 'B'], does: 'Show or hide the sidebar' },
        { keys: ['?'], does: 'Show these shortcuts' },
      ],
    },
    {
      where: 'In the message box',
      keys: [
        { keys: ['Enter'], does: 'Send your message' },
        { keys: ['Shift', 'Enter'], does: 'Start a new line' },
        { keys: ['Esc'], does: 'Stop the answer being written' },
        { keys: ['↑'], does: 'Edit your last message, when the box is empty' },
      ],
    },
  ];
