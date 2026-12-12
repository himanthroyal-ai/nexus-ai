'use client';

import { MEMORY_LIMIT, type MemoryItem, type PreferencesPatch } from '@nexus/shared';
import { BrainIcon, PencilIcon, PinIcon, SearchIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ApiError, updatePreferences } from '@/lib/api';
import {
  fetchMemories,
  forgetEverything,
  forgetMemory,
  MEMORY_GROUPS,
  memoryUseText,
  searchMemories,
  updateMemory,
} from '@/lib/memories';
import { cn } from '@/lib/utils';

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly memories: readonly MemoryItem[] };

/**
 * The memory manager (UI_DESIGN §5): everything NEXUS remembers about the user, by kind, with
 * search, edit, pin, forget and "forget everything", and the switches for memory itself.
 */
export function MemoryScreen() {
  const { state: auth, setMe } = useAuth();
  const me = auth.status === 'signed_in' ? auth.me : null;
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const searchId = useId();

  useEffect(() => {
    const controller = new AbortController();
    fetchMemories({ signal: controller.signal }).then(
      (list) => {
        setLoad({ status: 'ready', memories: list.memories });
      },
      () => {
        if (!controller.signal.aborted) setLoad({ status: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  const memories = load.status === 'ready' ? load.memories : [];
  const setMemories = (change: (current: readonly MemoryItem[]) => readonly MemoryItem[]) => {
    setLoad((current) =>
      current.status === 'ready'
        ? { status: 'ready', memories: change(current.memories) }
        : current,
    );
  };

  // The switches show the change at once, and go back if the server refuses it.
  const setPreference = async (patch: PreferencesPatch) => {
    if (!me) return;
    setMe({ ...me, preferences: { ...me.preferences, ...patch } });
    try {
      setMe({ ...me, preferences: await updatePreferences(patch) });
    } catch {
      setMe(me);
      setNotice('Your choice couldn’t be saved. Try again.');
    }
  };

  const togglePin = async (memory: MemoryItem) => {
    const pinned = !memory.pinned;
    const swap = (next: MemoryItem) => {
      setMemories((current) => current.map((item) => (item.id === memory.id ? next : item)));
    };
    swap({ ...memory, pinned });
    try {
      swap(await updateMemory(memory.id, { pinned }));
    } catch {
      swap(memory);
      setNotice(pinned ? 'The memory couldn’t be pinned. Try again.' : 'Try unpinning again.');
    }
  };

  const forget = async (memory: MemoryItem) => {
    setMemories((current) => current.filter((item) => item.id !== memory.id));
    try {
      await forgetMemory(memory.id);
      setNotice('Forgotten.');
    } catch (error) {
      // Already gone (forgotten in another tab, say): the same outcome.
      if (error instanceof ApiError && error.status === 404) return;
      setMemories((current) => [memory, ...current]);
      setNotice('The memory couldn’t be forgotten. Try again.');
    }
  };

  const confirmForgetEverything = async () => {
    setForgetting(true);
    try {
      const count = await forgetEverything();
      setMemories(() => []);
      setNotice(count === 1 ? 'Forgot 1 memory.' : `Forgot ${String(count)} memories.`);
      setConfirming(false);
    } catch {
      setNotice('NEXUS couldn’t forget everything. Try again.');
    } finally {
      setForgetting(false);
    }
  };

  const preferences = me?.preferences;
  const found = searchMemories(memories, query);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <BrainIcon aria-hidden="true" className="size-5 text-accent-text" />
        Memory
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        What NEXUS remembers about you, from your own words. It uses these to tailor answers, and
        never sends them to a provider that may train on your chats.
      </p>

      <section aria-label="Memory settings" className="mt-6 space-y-4 rounded-xl border p-4">
        <SettingSwitch
          label="Use memories in answers"
          description="When off, NEXUS neither uses nor saves memories. What’s here stays until you forget it."
          checked={preferences?.memoryEnabled ?? true}
          disabled={!preferences}
          onChange={(memoryEnabled) => {
            void setPreference({ memoryEnabled });
          }}
        />
        <SettingSwitch
          label="Remember new things automatically"
          description="After a message that says something lasting about you, like “I’m vegetarian”, or when you ask it to remember something."
          checked={(preferences?.memoryEnabled ?? true) && (preferences?.memoryAutoExtract ?? true)}
          disabled={preferences?.memoryEnabled !== true}
          onChange={(memoryAutoExtract) => {
            void setPreference({ memoryAutoExtract });
          }}
        />
      </section>

      <p role="status" className="mt-4 min-h-5 text-sm text-muted-foreground">
        {notice}
      </p>

      {load.status === 'loading' ? (
        <div className="mt-2 space-y-3" aria-busy="true">
          <p className="sr-only">Loading your memories…</p>
          <div className="h-10 animate-pulse rounded-lg bg-surface-2" />
          <div className="h-16 animate-pulse rounded-lg bg-surface-2" />
          <div className="h-16 animate-pulse rounded-lg bg-surface-2" />
        </div>
      ) : load.status === 'failed' ? (
        <div className="mt-2 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <p>Your memories couldn’t be loaded.</p>
          <Button
            className="mt-3"
            variant="outline"
            onClick={() => {
              setLoad({ status: 'loading' });
              setAttempt((current) => current + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <div className="relative min-w-48 flex-1">
              <label htmlFor={searchId} className="sr-only">
                Search memories
              </label>
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle-foreground"
              />
              <Input
                id={searchId}
                type="search"
                value={query}
                placeholder="Search memories"
                className="pl-9"
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
              />
            </div>
            <p className="text-xs text-subtle-foreground tabular-nums">
              {memories.length.toLocaleString()} of {MEMORY_LIMIT.toLocaleString()}
            </p>
            <Button
              variant="outline"
              className="text-destructive"
              disabled={memories.length === 0}
              onClick={() => {
                setConfirming(true);
              }}
            >
              <Trash2Icon aria-hidden="true" />
              Forget everything
            </Button>
          </div>

          {memories.length === 0 ? (
            <div className="mt-6 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              <p className="font-medium text-foreground">Nothing remembered yet</p>
              <p className="mt-1">
                Tell NEXUS something about yourself, like “I’m vegetarian”, or say “remember that I
                use Windows”, and it will appear here.
              </p>
            </div>
          ) : found.length === 0 ? (
            <p className="mt-6 text-sm text-muted-foreground">
              No memory contains “{query.trim()}”.
            </p>
          ) : (
            MEMORY_GROUPS.map(({ kind, title }) => {
              const items = found.filter((memory) => memory.kind === kind);
              if (items.length === 0) return null;
              return (
                <section key={kind} aria-label={title} className="mt-6">
                  <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {title} <span className="font-normal">({items.length})</span>
                  </h2>
                  <ul className="mt-2 divide-y rounded-xl border">
                    {items.map((memory) => (
                      <MemoryRow
                        key={memory.id}
                        memory={memory}
                        onSaved={(next) => {
                          setMemories((current) =>
                            current.map((item) => (item.id === next.id ? next : item)),
                          );
                        }}
                        onTogglePin={() => {
                          void togglePin(memory);
                        }}
                        onForget={() => {
                          void forget(memory);
                        }}
                      />
                    ))}
                  </ul>
                </section>
              );
            })
          )}
        </>
      )}

      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (!forgetting) setConfirming(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Forget everything?</AlertDialogTitle>
          <AlertDialogDescription>
            NEXUS will forget all{' '}
            {memories.length === 1 ? 'of your 1 memory' : `${String(memories.length)} memories`}.
            This can’t be undone, and answers that used them keep no copy.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={forgetting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={forgetting}
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={(event) => {
                // Stay open until the server has forgotten them.
                event.preventDefault();
                void confirmForgetEverything();
              }}
            >
              {forgetting ? 'Forgetting…' : 'Forget everything'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SettingSwitch({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className={cn('text-sm font-medium', disabled && 'opacity-60')}>
          {label}
        </label>
        <p id={`${id}-description`} className="mt-0.5 text-[13px] text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        aria-describedby={`${id}-description`}
        onCheckedChange={onChange}
      />
    </div>
  );
}

function MemoryRow({
  memory,
  onSaved,
  onTogglePin,
  onForget,
}: {
  readonly memory: MemoryItem;
  readonly onSaved: (memory: MemoryItem) => void;
  readonly onTogglePin: () => void;
  readonly onForget: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memory.content);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const contentId = useId();

  const save = async () => {
    const next = draft.trim();
    if (next === '' || next === memory.content) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError('');
    try {
      onSaved(await updateMemory(memory.id, { content: next }));
      setEditing(false);
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.body
          ? caught.body.message
          : 'The memory couldn’t be saved. Try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="flex items-start gap-3 px-3 py-3">
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label htmlFor={`${contentId}-edit`} className="sr-only">
              Edit the memory
            </label>
            <textarea
              id={`${contentId}-edit`}
              value={draft}
              maxLength={500}
              rows={2}
              aria-invalid={error !== '' || undefined}
              aria-describedby={error === '' ? undefined : `${contentId}-error`}
              className="block w-full resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setEditing(false);
                  setDraft(memory.content);
                  setError('');
                }
              }}
            />
            {error === '' ? null : (
              <p id={`${contentId}-error`} className="mt-1 text-xs text-destructive">
                {error}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setDraft(memory.content);
                  setError('');
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p id={contentId} className="text-sm leading-snug">
              {memory.content}
            </p>
            <p className="mt-1 text-xs text-subtle-foreground">
              {memory.pinned ? 'Pinned · ' : ''}
              {memoryUseText(memory)}
            </p>
          </>
        )}
      </div>
      {editing ? null : (
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Pin"
            aria-pressed={memory.pinned}
            aria-describedby={contentId}
            className={cn(memory.pinned && 'text-accent-text')}
            onClick={onTogglePin}
          >
            <PinIcon aria-hidden="true" className={cn(memory.pinned && 'fill-current')} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Edit"
            aria-describedby={contentId}
            onClick={() => {
              setDraft(memory.content);
              setEditing(true);
            }}
          >
            <PencilIcon aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Forget"
            aria-describedby={contentId}
            onClick={onForget}
          >
            <Trash2Icon aria-hidden="true" />
          </Button>
        </div>
      )}
    </li>
  );
}
