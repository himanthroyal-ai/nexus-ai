'use client';

import type { DocumentItem, KnowledgeBase } from '@nexus/shared';
import {
  DownloadIcon,
  EllipsisIcon,
  FileTextIcon,
  ListIcon,
  PencilIcon,
  RotateCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { addedText, documentFacts, documentState } from '@/lib/documents/labels';
import { cn } from '@/lib/utils';

interface DocumentRowProps {
  readonly document: DocumentItem;
  readonly knowledgeBases: readonly KnowledgeBase[];
  /** It is being added on this page now. */
  readonly beingAdded: boolean;
  readonly onPreview: () => void;
  readonly onDownload: () => void;
  /** Resolves to a problem to show, or null once renamed. */
  readonly onRename: (title: string) => Promise<string | null>;
  readonly onSetInKnowledgeBase: (knowledgeBase: KnowledgeBase, inside: boolean) => void;
  /** Add the file again, to go on with an unfinished or failed document. */
  readonly onAddAgain: () => void;
  readonly onDelete: () => void;
}

/** A document on the Knowledge page: what it is, where it stands, and what can be done. */
export function DocumentRow({
  document,
  knowledgeBases,
  beingAdded,
  onPreview,
  onDownload,
  onRename,
  onSetInKnowledgeBase,
  onAddAgain,
  onDelete,
}: DocumentRowProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(document.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const state = documentState(document, beingAdded);
  const ready = document.status === 'ready';
  const inBases = knowledgeBases.filter((base) => base.documentIds.includes(document.id));

  const save = async () => {
    const title = draft.trim();
    if (title === '' || title === document.title) {
      setEditing(false);
      setDraft(document.title);
      return;
    }
    setSaving(true);
    const problem = await onRename(title);
    setSaving(false);
    if (problem === null) {
      setEditing(false);
      setError('');
    } else {
      setError(problem);
    }
  };

  return (
    <li className="flex items-start gap-3 px-3 py-3">
      <FileTextIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-subtle-foreground" />
      <div className="min-w-0 flex-1">
        {editing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label htmlFor={`${id}-title`} className="sr-only">
              Title of {document.title}
            </label>
            <Input
              id={`${id}-title`}
              value={draft}
              maxLength={300}
              autoFocus
              aria-invalid={error !== '' || undefined}
              aria-describedby={error === '' ? undefined : `${id}-error`}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setEditing(false);
                  setDraft(document.title);
                  setError('');
                }
              }}
            />
            {error === '' ? null : (
              <p id={`${id}-error`} className="mt-1 text-xs text-destructive-text">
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
                onClick={() => {
                  setEditing(false);
                  setDraft(document.title);
                  setError('');
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="max-w-full truncate rounded text-left text-sm font-medium hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none disabled:no-underline dark:focus-visible:ring-ring/50"
            disabled={!ready}
            aria-label={`${document.title}: show its passages`}
            onClick={onPreview}
          >
            {document.title}
          </button>
        )}
        <p className="mt-0.5 text-xs text-subtle-foreground">
          {documentFacts(document)} · {addedText(document.createdAt)}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span
            className={cn(
              'rounded-full border px-2 py-px font-medium',
              state.tone === 'ready' && 'border-success/40 text-success',
              state.tone === 'working' && 'border-info/40 text-info',
              state.tone === 'unfinished' && 'border-warning/40 text-warning',
              state.tone === 'failed' && 'border-destructive/40 text-destructive',
            )}
          >
            {state.label}
          </span>
          {inBases.map((base) => (
            <span
              key={base.id}
              className="rounded-full bg-surface-2 px-2 py-px text-muted-foreground"
            >
              {base.name}
            </span>
          ))}
        </p>
        {'detail' in state ? (
          <p className="mt-1 text-xs text-muted-foreground">{state.detail}</p>
        ) : null}
        {document.flaggedChunks > 0 ? (
          <p className="mt-1 flex items-start gap-1.5 text-xs text-warning">
            <TriangleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            {document.flaggedChunks === 1
              ? '1 passage reads like instructions to an AI. Answers use it only as information.'
              : `${document.flaggedChunks.toLocaleString()} passages read like instructions to ` +
                'an AI. Answers use them only as information.'}
          </p>
        ) : null}
      </div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${document.title}`}>
            <EllipsisIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-96 w-60 overflow-y-auto">
          {ready ? (
            <>
              <DropdownMenuItem onSelect={onPreview}>
                <ListIcon aria-hidden="true" />
                Show passages
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onDownload}>
                <DownloadIcon aria-hidden="true" />
                Download
              </DropdownMenuItem>
            </>
          ) : state.tone === 'working' ? null : (
            <DropdownMenuItem onSelect={onAddAgain}>
              <RotateCwIcon aria-hidden="true" />
              Add the file again
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => {
              setDraft(document.title);
              setEditing(true);
            }}
          >
            <PencilIcon aria-hidden="true" />
            Rename
          </DropdownMenuItem>
          {ready && knowledgeBases.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                In knowledge bases
              </DropdownMenuLabel>
              {knowledgeBases.map((base) => (
                <DropdownMenuCheckboxItem
                  key={base.id}
                  checked={base.documentIds.includes(document.id)}
                  // Stay open, to choose several.
                  onSelect={(event) => {
                    event.preventDefault();
                  }}
                  onCheckedChange={(checked) => {
                    onSetInKnowledgeBase(base, checked);
                  }}
                >
                  <span className="truncate">{base.name}</span>
                </DropdownMenuCheckboxItem>
              ))}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2Icon aria-hidden="true" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
