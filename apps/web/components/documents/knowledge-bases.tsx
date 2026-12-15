'use client';

import type { KnowledgeBase } from '@nexus/shared';
import { EllipsisIcon, LibraryIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface KnowledgeBasesProps {
  readonly knowledgeBases: readonly KnowledgeBase[];
  readonly limit: number;
  /** The knowledge base whose documents are shown, or null for all. */
  readonly shown: string | null;
  readonly onShow: (id: string | null) => void;
  /** Each resolves to a problem to show, or null once done. */
  readonly onCreate: (name: string, description: string | null) => Promise<string | null>;
  readonly onUpdate: (
    knowledgeBase: KnowledgeBase,
    name: string,
    description: string | null,
  ) => Promise<string | null>;
  readonly onDelete: (knowledgeBase: KnowledgeBase) => void;
}

/**
 * Knowledge bases: named groups of documents, to search together. The message box's Docs menu
 * chooses them.
 */
export function KnowledgeBases({
  knowledgeBases,
  limit,
  shown,
  onShow,
  onCreate,
  onUpdate,
  onDelete,
}: KnowledgeBasesProps) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <section aria-labelledby="knowledge-bases-heading" className="mt-8">
      <div className="flex items-center justify-between gap-3">
        <h2
          id="knowledge-bases-heading"
          className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
        >
          Knowledge bases{' '}
          <span className="font-normal">
            ({knowledgeBases.length.toLocaleString()} of {limit.toLocaleString()})
          </span>
        </h2>
        <Button
          variant="outline"
          size="sm"
          disabled={creating || knowledgeBases.length >= limit}
          onClick={() => {
            setCreating(true);
          }}
        >
          <PlusIcon aria-hidden="true" />
          New knowledge base
        </Button>
      </div>
      {creating ? (
        <KnowledgeBaseForm
          className="mt-3 rounded-xl border p-3"
          submitLabel="Make it"
          onSubmit={async (name, description) => {
            const problem = await onCreate(name, description);
            if (problem === null) setCreating(false);
            return problem;
          }}
          onCancel={() => {
            setCreating(false);
          }}
        />
      ) : null}
      {knowledgeBases.length === 0 ? (
        creating ? null : (
          <p className="mt-3 text-sm text-muted-foreground">
            Group documents to search them together, such as “Course notes” or “Tax 2026”. Then
            choose the group in the message box’s Docs menu.
          </p>
        )
      ) : (
        <ul className="mt-3 divide-y rounded-xl border">
          {knowledgeBases.map((base) =>
            editing === base.id ? (
              <li key={base.id} className="p-3">
                <KnowledgeBaseForm
                  initial={base}
                  submitLabel="Save"
                  onSubmit={async (name, description) => {
                    const problem = await onUpdate(base, name, description);
                    if (problem === null) setEditing(null);
                    return problem;
                  }}
                  onCancel={() => {
                    setEditing(null);
                  }}
                />
              </li>
            ) : (
              <li key={base.id} className="flex items-start gap-3 px-3 py-2.5">
                <LibraryIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-subtle-foreground"
                />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    aria-pressed={shown === base.id}
                    aria-label={`${base.name}: show only its documents`}
                    className={cn(
                      'max-w-full truncate rounded text-left text-sm font-medium hover:underline focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50',
                      shown === base.id && 'text-accent-text',
                    )}
                    onClick={() => {
                      onShow(shown === base.id ? null : base.id);
                    }}
                  >
                    {base.name}
                  </button>
                  <p className="mt-0.5 text-xs text-subtle-foreground">
                    {base.documentIds.length === 1
                      ? '1 document'
                      : `${base.documentIds.length.toLocaleString()} documents`}
                    {base.description ? ` · ${base.description}` : ''}
                  </p>
                </div>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${base.name}`}>
                      <EllipsisIcon aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={() => {
                        setEditing(base.id);
                      }}
                    >
                      <PencilIcon aria-hidden="true" />
                      Rename or describe
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        onDelete(base);
                      }}
                    >
                      <Trash2Icon aria-hidden="true" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}

function KnowledgeBaseForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  className,
}: {
  readonly initial?: KnowledgeBase;
  readonly submitLabel: string;
  readonly onSubmit: (name: string, description: string | null) => Promise<string | null>;
  readonly onCancel: () => void;
  readonly className?: string;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const id = useId();

  return (
    <form
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (trimmed === '') {
          setError('Give it a name.');
          return;
        }
        setSaving(true);
        void onSubmit(trimmed, description.trim() === '' ? null : description.trim()).then(
          (problem) => {
            setSaving(false);
            setError(problem ?? '');
          },
        );
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-name`} className="text-xs font-medium">
            Name
          </label>
          <Input
            id={`${id}-name`}
            className="mt-1"
            value={name}
            maxLength={120}
            autoFocus
            aria-invalid={error !== '' || undefined}
            aria-describedby={error === '' ? undefined : `${id}-error`}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor={`${id}-description`} className="text-xs font-medium">
            Description <span className="font-normal text-subtle-foreground">(optional)</span>
          </label>
          <Input
            id={`${id}-description`}
            className="mt-1"
            value={description}
            maxLength={2000}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </div>
      </div>
      {error === '' ? null : (
        <p id={`${id}-error`} role="alert" className="mt-2 text-xs text-destructive-text">
          {error}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? 'Saving…' : submitLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
