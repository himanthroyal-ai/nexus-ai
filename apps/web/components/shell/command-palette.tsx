'use client';

import type { ConversationSearchResult, MemoryItem } from '@nexus/shared';
import {
  BrainIcon,
  FileTextIcon,
  KeyboardIcon,
  MessageSquareIcon,
  SearchIcon,
  type LucideIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useConversations } from '@/components/conversations/conversations-provider';
import { useDocuments } from '@/components/documents/documents-provider';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { searchConversations } from '@/lib/chat/api';
import { snippetParts } from '@/lib/chat/conversation-list';
import { fetchMemories } from '@/lib/memories';
import {
  GROUP_TITLE,
  isApple,
  keyLabel,
  PALETTE_GROUPS,
  PALETTE_LIMITS,
  paletteItems,
  stepItem,
  type PaletteGroup,
  type PaletteItem,
  type ShortcutKey,
} from '@/lib/palette';
import { cn } from '@/lib/utils';

/** How long typing pauses before the chats are searched. */
const SEARCH_DELAY_MS = 200;

const GROUP_ICON: Readonly<Record<PaletteGroup, LucideIcon>> = {
  go: SearchIcon,
  recent: MessageSquareIcon,
  chats: MessageSquareIcon,
  documents: FileTextIcon,
  memories: BrainIcon,
};

const noSubscription = () => () => undefined;

/** Whether shortcuts here are written with ⌘. The page is built without a browser: not then. */
export function useApple(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => isApple(navigator.userAgent),
    () => false,
  );
}

/** A shortcut's keys, as this keyboard writes them. */
export function Keys({
  keys,
  className,
  'aria-hidden': hidden,
}: {
  readonly keys: readonly ShortcutKey[];
  readonly className?: string;
  /** For a hint beside a control that already says what it does. */
  readonly 'aria-hidden'?: boolean;
}) {
  const apple = useApple();
  return (
    <span aria-hidden={hidden} className={cn('inline-flex items-center gap-1', className)}>
      {keys.map((key) => (
        <kbd
          key={key}
          className="min-w-5 rounded border border-border bg-muted px-1 text-center font-mono text-[11px] leading-5 text-muted-foreground"
        >
          {keyLabel(key, apple)}
        </kbd>
      ))}
    </span>
  );
}

/**
 * For a dialog opened by a key rather than a button: when it closes, focus goes back to where it
 * was, as it does for a dialog with a trigger button.
 */
export function useReturnFocus() {
  const returnTo = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      // The dialog hasn't taken focus yet: this is what had it.
      returnTo.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (event: Event) => {
      const target = returnTo.current;
      returnTo.current = null;
      if (target === null || !target.isConnected || target === document.body) return;
      event.preventDefault();
      target.focus();
    },
  };
}

interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onShowShortcuts: () => void;
}

/**
 * The search palette (Ctrl/⌘ + K): finds chats, documents and memories, and goes to a page.
 * Focus stays in the box; the arrow keys choose an item and Enter opens it.
 */
export function CommandPalette({ open, onOpenChange, onShowShortcuts }: CommandPaletteProps) {
  const returnFocus = useReturnFocus();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-palette=""
        {...returnFocus}
        className="top-[12vh] max-w-xl translate-y-0 gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">
          Search your chats, documents and memories, or go to a page. Use the up and down arrow keys
          to choose, and Enter to open.
        </DialogDescription>
        {/* Mounted while open only, so every opening starts afresh. */}
        <PaletteBody
          onDone={() => {
            onOpenChange(false);
          }}
          onShowShortcuts={onShowShortcuts}
        />
      </DialogContent>
    </Dialog>
  );
}

type Loaded<T> =
  { readonly status: 'loading' | 'failed' } | { readonly status: 'ready'; readonly items: T };

interface ChatSearch {
  /** The text these results are for. */
  readonly text: string;
  /** null: the search failed. */
  readonly items: readonly ConversationSearchResult[] | null;
}

function PaletteBody({
  onDone,
  onShowShortcuts,
}: {
  readonly onDone: () => void;
  readonly onShowShortcuts: () => void;
}) {
  const router = useRouter();
  const { list } = useConversations();
  const { library, load } = useDocuments();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatSearch | null>(null);
  const [memories, setMemories] = useState<Loaded<readonly MemoryItem[]>>({ status: 'loading' });
  const ids = useId();
  const listboxId = `${ids}-results`;
  const text = query.trim();

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    fetchMemories({ signal: controller.signal }).then(
      (found) => {
        setMemories({ status: 'ready', items: found.memories });
      },
      () => {
        if (!controller.signal.aborted) setMemories({ status: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (text === '') return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchConversations(text, { signal: controller.signal, limit: PALETTE_LIMITS.chats }).then(
        (found) => {
          setChats({ text, items: found.items });
        },
        () => {
          if (!controller.signal.aborted) setChats({ text, items: null });
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  const chatsNow = chats?.text === text ? chats : null;
  const items = paletteItems({
    query,
    recent: list.items,
    chats: chatsNow?.items ?? null,
    documents: library.status === 'ready' ? library.documents : null,
    memories: memories.status === 'ready' ? memories.items : null,
  });
  const active = items.some((item) => item.id === chosen) ? chosen : (items[0]?.id ?? null);
  const optionId = (id: string) => `${ids}-${id}`;

  useEffect(() => {
    if (active === null) return;
    document.getElementById(`${ids}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, ids]);

  const openItem = (item: PaletteItem) => {
    onDone();
    if (item.target.kind === 'shortcuts') {
      onShowShortcuts();
    } else {
      router.push(item.target.href);
    }
  };

  // What is still on its way, and what failed, for this text.
  const searching = text !== '' && chatsNow === null;
  const problems = [
    text !== '' && chatsNow !== null && chatsNow.items === null
      ? 'Chats couldn’t be searched.'
      : null,
    text !== '' && library.status === 'failed' ? 'Documents couldn’t be loaded.' : null,
    text !== '' && memories.status === 'failed' ? 'Memories couldn’t be loaded.' : null,
  ].filter((problem) => problem !== null);
  const count = items.length;
  const counted =
    text === ''
      ? ''
      : count === 0
        ? searching
          ? 'Searching…'
          : `Nothing matches “${text}”.`
        : `${count === 1 ? '1 result' : `${String(count)} results`}${searching ? ', still searching chats' : ''}.`;

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 pr-12">
        <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <input
          role="combobox"
          aria-label="Search"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={active === null ? undefined : optionId(active)}
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          placeholder="Search chats, documents and memories…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setChosen(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setChosen(stepItem(items, active, event.key === 'ArrowDown' ? 1 : -1));
            } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              const item = items.find((candidate) => candidate.id === active);
              if (!item) return;
              event.preventDefault();
              openItem(item);
            }
          }}
          className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>

      <div
        id={listboxId}
        role="listbox"
        aria-label="Results"
        className="max-h-[min(60vh,26rem)] overflow-y-auto p-1.5"
      >
        {PALETTE_GROUPS.map((group) => {
          const inGroup = items.filter((item) => item.group === group);
          if (inGroup.length === 0) return null;
          const headingId = `${ids}-${group}`;
          return (
            <div key={group} role="group" aria-labelledby={headingId} className="py-1">
              <div
                id={headingId}
                className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground"
              >
                {GROUP_TITLE[group]}
              </div>
              {inGroup.map((item) => (
                <Option
                  key={item.id}
                  id={optionId(item.id)}
                  item={item}
                  active={item.id === active}
                  onPoint={() => {
                    if (item.id !== active) setChosen(item.id);
                  }}
                  onOpen={() => {
                    openItem(item);
                  }}
                />
              ))}
            </div>
          );
        })}
      </div>

      <div className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
        <p role="status" className={cn(text === '' && 'sr-only', count > 0 && 'sr-only')}>
          {counted}
        </p>
        {problems.length > 0 ? (
          <p role="alert" className="text-destructive-text">
            {problems.join(' ')}
          </p>
        ) : null}
        <p aria-hidden="true" className="hidden sm:block">
          ↑ ↓ to choose · Enter to open · Esc to close
        </p>
      </div>
    </div>
  );
}

function Option({
  id,
  item,
  active,
  onPoint,
  onOpen,
}: {
  readonly id: string;
  readonly item: PaletteItem;
  readonly active: boolean;
  readonly onPoint: () => void;
  readonly onOpen: () => void;
}) {
  const Icon = item.id === 'go:shortcuts' ? KeyboardIcon : GROUP_ICON[item.group];
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      // Focus stays in the search box.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onMouseMove={onPoint}
      onClick={onOpen}
      className={cn(
        'flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm',
        active && 'bg-muted text-foreground',
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{item.label}</span>
        {item.snippet === null ? null : (
          <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
            {snippetParts(item.snippet).map((part, index) =>
              part.match ? (
                <mark key={index} className="rounded-sm bg-primary/25 px-0.5 text-foreground">
                  {part.text}
                </mark>
              ) : (
                <span key={index}>{part.text}</span>
              ),
            )}
          </span>
        )}
        {item.detail === null ? null : (
          <span className="mt-0.5 block text-xs text-muted-foreground">{item.detail}</span>
        )}
      </span>
      {item.shortcut === null ? null : <Keys keys={item.shortcut} className="shrink-0" />}
    </div>
  );
}
