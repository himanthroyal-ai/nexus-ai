'use client';

import type { Conversation, ConversationSearchResult } from '@nexus/shared';
import {
  EllipsisIcon,
  FolderInputIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ProjectSwitcher } from '@/components/projects/project-switcher';
import { useProjects } from '@/components/projects/projects-provider';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ErrorState } from '@/components/ui/states';
import { searchConversations } from '@/lib/chat/api';
import { groupConversations, snippetParts, titleOf } from '@/lib/chat/conversation-list';
import { cn } from '@/lib/utils';
import { useConversations } from './conversations-provider';

/** Searching waits until typing pauses. */
const SEARCH_DELAY_MS = 250;
const TITLE_MAX_CHARS = 200;

const ROW =
  'rounded-lg text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50 focus-visible:outline-none';
const ROW_ACTIVE = 'bg-sidebar-accent font-medium text-sidebar-accent-foreground';

/** The open conversation, if any. */
function useOpenConversationId(): string | null {
  const pathname = usePathname();
  const id = useSearchParams().get('id');
  return pathname === '/chat' ? id : null;
}

/** The sidebar's chats: search, then pinned and recent conversations. */
export function ConversationList({ onNavigate }: { readonly onNavigate?: () => void }) {
  const headingId = useId();
  const [query, setQuery] = useState('');
  const text = query.trim();
  const { notice, dismissNotice, moved, dismissMoved } = useConversations();

  return (
    <section aria-labelledby={headingId} className="mt-4 flex min-h-0 flex-1 flex-col">
      <h2 id={headingId} className="sr-only">
        Chats
      </h2>
      <ProjectSwitcher />
      <div className="relative mx-3">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-subtle-foreground"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="Search chats"
          placeholder="Search chats"
          value={query}
          maxLength={200}
          className="h-8 w-full rounded-lg border border-input bg-transparent pr-2 pl-8 text-[13px] outline-none placeholder:text-subtle-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query !== '') {
              event.preventDefault();
              setQuery('');
            }
          }}
        />
      </div>
      {notice === null ? null : (
        <div
          role="alert"
          className="mx-3 mt-2 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs"
        >
          <p className="min-w-0 flex-1">{notice}</p>
          <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={dismissNotice}>
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      )}
      {/* Always there, so a screen reader hears what is put in it. */}
      <div role="status">
        {moved === null ? null : (
          <div className="mx-3 mt-2 flex items-start gap-2 rounded-lg border bg-surface-2 px-2.5 py-1.5 text-xs">
            <p className="min-w-0 flex-1 break-words">{moved}</p>
            <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={dismissMoved}>
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      <div className="relative mt-2 min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {text === '' ? (
          <Recent onNavigate={onNavigate} />
        ) : (
          <SearchResults text={text} onNavigate={onNavigate} />
        )}
      </div>
    </section>
  );
}

/** Pinned and recent conversations, grouped by day. */
function Recent({ onNavigate }: { readonly onNavigate?: (() => void) | undefined }) {
  const { list, reload, loadMore } = useConversations();
  const openId = useOpenConversationId();
  // Day groups are worked out when the sidebar opens.
  const [now] = useState(() => new Date());

  if (list.status === 'loading') return <ListSkeleton />;
  if (list.status === 'failed') {
    return (
      <ErrorState
        title="Your chats could not be loaded."
        error={list.error}
        onRetry={reload}
        className="mx-1 my-2 p-3 text-[13px]"
      />
    );
  }
  if (list.items.length === 0) {
    return (
      <p className="px-2.5 py-2 text-[13px] text-muted-foreground">
        No chats yet. Start one with New chat.
      </p>
    );
  }

  return (
    <>
      {groupConversations(list.items, now).map((group) => (
        <div key={group.label} className="mt-4 first:mt-0">
          <h3 className="px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-subtle-foreground uppercase">
            {group.label}
          </h3>
          <ul className="space-y-0.5">
            {group.items.map((conversation) => (
              <ConversationItem
                key={conversation.id}
                conversation={conversation}
                open={conversation.id === openId}
                onNavigate={onNavigate}
              />
            ))}
          </ul>
        </div>
      ))}
      {list.nextCursor === null ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="mt-2 w-full text-muted-foreground"
          disabled={list.loadingMore}
          onClick={loadMore}
        >
          {list.loadingMore ? 'Loading…' : 'Show more'}
        </Button>
      )}
    </>
  );
}

function ListSkeleton() {
  return (
    <div aria-busy="true" className="space-y-2 px-2.5 py-1">
      <p className="sr-only">Loading your chats…</p>
      {[80, 65, 72, 55].map((width) => (
        <div
          key={width}
          className="h-4 animate-pulse rounded bg-surface-2"
          style={{ width: `${String(width)}%` }}
        />
      ))}
    </div>
  );
}

/** Shown while the sidebar waits for the page address. */
export function ConversationListFallback() {
  return (
    <div className="mt-4 flex-1 px-3">
      <ListSkeleton />
    </div>
  );
}

function ConversationItem({
  conversation,
  open,
  onNavigate,
}: {
  readonly conversation: Conversation;
  readonly open: boolean;
  readonly onNavigate?: (() => void) | undefined;
}) {
  const { rename, setPinned, remove } = useConversations();
  const { projects } = useProjects();
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const title = titleOf(conversation);

  if (renaming) {
    return (
      <li>
        <RenameField
          initial={conversation.title}
          onDone={(next) => {
            setRenaming(false);
            if (next !== null) void rename(conversation, next);
          }}
        />
      </li>
    );
  }

  const confirmDelete = async () => {
    setDeleting(true);
    const removed = await remove(conversation);
    setDeleting(false);
    setConfirming(false);
    if (removed && open) router.replace('/chat');
  };

  return (
    <li className="group/item relative">
      <Link
        href={`/chat?id=${conversation.id}`}
        aria-current={open ? 'page' : undefined}
        onClick={onNavigate}
        className={cn(ROW, 'flex h-8 items-center pr-8 pl-2.5', open && ROW_ACTIVE)}
      >
        <span className={cn('truncate', conversation.title === '' && 'italic')}>{title}</span>
      </Link>
      {/* Not modal: a modal menu and the dialog it opens would both hold the focus. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Options for ${title}`}
            className="absolute top-1 right-1 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"
          >
            <EllipsisIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-40">
          <DropdownMenuItem
            onSelect={() => {
              setRenaming(true);
            }}
          >
            <PencilIcon aria-hidden="true" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              void setPinned(conversation, !conversation.pinned);
            }}
          >
            {conversation.pinned ? (
              <PinOffIcon aria-hidden="true" />
            ) : (
              <PinIcon aria-hidden="true" />
            )}
            {conversation.pinned ? 'Unpin' : 'Pin'}
          </DropdownMenuItem>
          {projects.length > 0 || conversation.projectId !== null ? (
            <DropdownMenuItem
              onSelect={() => {
                setMoving(true);
              }}
            >
              <FolderInputIcon aria-hidden="true" />
              Move to project…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setConfirming(true);
            }}
          >
            <Trash2Icon aria-hidden="true" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (!deleting) setConfirming(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
          <AlertDialogDescription>
            “{title}” and all its messages will be deleted. This can’t be undone.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className={buttonVariants({ variant: 'danger', size: 'lg' })}
              onClick={(event) => {
                // Stay open until the server has deleted it.
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <MoveDialog
        conversation={conversation}
        title={title}
        open={moving}
        onOpenChange={setMoving}
      />
    </li>
  );
}

/** Where a chat goes: Personal or one of the projects, except where it is now. */
function MoveDialog({
  conversation,
  title,
  open,
  onOpenChange,
}: {
  readonly conversation: Conversation;
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle className="break-words">Move “{title}”</DialogTitle>
        <DialogDescription>Choose where this chat belongs.</DialogDescription>
        {/* Inside the content, so each opening starts afresh. */}
        <MoveForm
          conversation={conversation}
          onDone={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function MoveForm({
  conversation,
  onDone,
}: {
  readonly conversation: Conversation;
  readonly onDone: () => void;
}) {
  const { projects } = useProjects();
  const { move } = useConversations();
  const name = useId();
  const places = [
    { id: null, name: 'Personal' },
    ...projects.map((project) => ({ id: project.id, name: project.name })),
  ].filter((place) => place.id !== conversation.projectId);
  const [chosen, setChosen] = useState<string | null | undefined>(places[0]?.id);

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen === undefined) return;
        // The list changes at once; a refusal puts the chat back and says so.
        void move(conversation, chosen);
        onDone();
      }}
    >
      <fieldset className="grid max-h-72 gap-1 overflow-y-auto">
        <legend className="sr-only">Move to</legend>
        {places.map((place) => (
          <label
            key={place.id ?? 'personal'}
            className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors hover:bg-surface-2 has-checked:bg-surface-2 has-focus-visible:ring-3 has-focus-visible:ring-ring dark:has-focus-visible:ring-ring/50"
          >
            <input
              type="radio"
              name={name}
              checked={chosen === place.id}
              onChange={() => {
                setChosen(place.id);
              }}
              className="size-4 shrink-0 accent-accent-text focus-visible:outline-none"
            />
            <span className="min-w-0 truncate">{place.name}</span>
          </label>
        ))}
      </fieldset>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" size="lg">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" size="lg" disabled={chosen === undefined}>
          Move
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Edits a title in place: Enter or leaving the field saves, Esc cancels. */
function RenameField({
  initial,
  onDone,
}: {
  readonly initial: string;
  /** The new title, or null to keep the old one. */
  readonly onDone: (title: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const finished = useRef(false);
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const next = value.trim();
    onDone(save && next !== '' ? next : null);
  };

  return (
    <input
      aria-label="Chat title"
      value={value}
      maxLength={TITLE_MAX_CHARS}
      autoFocus
      className="h-8 w-full rounded-lg border border-ring/60 bg-surface-1 px-2.5 text-[13px] outline-none focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50"
      onFocus={(event) => {
        event.currentTarget.select();
      }}
      onChange={(event) => {
        setValue(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => {
        finish(true);
      }}
    />
  );
}

interface SearchState {
  /** The text these results are for. */
  readonly text: string;
  /** null: the search failed. */
  readonly items: readonly ConversationSearchResult[] | null;
}

/** Conversations matching `text`; the previous results stay until the new ones arrive. */
function SearchResults({
  text,
  onNavigate,
}: {
  readonly text: string;
  readonly onNavigate?: (() => void) | undefined;
}) {
  const [result, setResult] = useState<SearchState | null>(null);
  const openId = useOpenConversationId();

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchConversations(text, { signal: controller.signal }).then(
        (found) => {
          setResult({ text, items: found.items });
        },
        () => {
          if (!controller.signal.aborted) setResult({ text, items: null });
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  if (result === null) {
    return (
      <p role="status" className="px-2.5 py-2 text-[13px] text-muted-foreground">
        Searching…
      </p>
    );
  }
  if (result.items === null) {
    return (
      <p role="alert" className="px-2.5 py-2 text-[13px] text-muted-foreground">
        Search isn’t working right now. Try again in a moment.
      </p>
    );
  }
  if (result.items.length === 0) {
    return (
      <p role="status" className="px-2.5 py-2 text-[13px] break-words text-muted-foreground">
        No chats match “{result.text}”.
      </p>
    );
  }

  const count = result.items.length;
  return (
    <div aria-busy={result.text !== text}>
      <p role="status" className="sr-only">
        {count === 1 ? '1 chat found' : `${String(count)} chats found`}
      </p>
      <ul className="space-y-0.5">
        {result.items.map(({ conversation, snippet }) => (
          <li key={conversation.id}>
            <Link
              href={`/chat?id=${conversation.id}`}
              aria-current={conversation.id === openId ? 'page' : undefined}
              onClick={onNavigate}
              className={cn(ROW, 'block px-2.5 py-1.5', conversation.id === openId && ROW_ACTIVE)}
            >
              <span className="block truncate font-medium text-foreground">
                {titleOf(conversation)}
              </span>
              {snippet === null ? null : (
                <span className="mt-0.5 line-clamp-2 text-xs">
                  {snippetParts(snippet).map((part, index) =>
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
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
