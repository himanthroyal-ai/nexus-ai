'use client';

import {
  ChevronDownIcon,
  FileTextIcon,
  LibraryBigIcon,
  LibraryIcon,
  LoaderCircleIcon,
  PaperclipIcon,
  RotateCwIcon,
  SettingsIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useDocuments, type UploadItem } from '@/components/documents/documents-provider';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ACCEPTED_EXTENSIONS } from '@/lib/documents/labels';
import {
  docsLabel,
  pruneChoice,
  withAttached,
  withDocument,
  withKnowledgeBase,
  type DocsChoice,
} from '@/lib/documents/scope';
import { addFraction } from '@/lib/documents/upload';
import { cn } from '@/lib/utils';

export interface DocsState {
  /** What the next message is answered from; null: Docs is off. */
  readonly choice: DocsChoice | null;
  readonly setChoice: (choice: DocsChoice | null) => void;
  /** Adds files from the message box; each is answered from once it is ready. */
  readonly attach: (files: readonly File[]) => void;
  /** Files attached here that are not ready yet, or that failed. */
  readonly attachments: readonly UploadItem[];
  /** Stops a file being attached, or takes a failed one away. */
  readonly dismissAttachment: (key: string) => void;
  /** A file is still being added: the message waits for it. */
  readonly adding: boolean;
}

const active = (upload: UploadItem) => upload.status === 'queued' || upload.status === 'adding';

/** Docs in the message box: on or off, what it answers from, and files attached there. */
export function useDocsChoice(initial: DocsChoice | null): DocsState {
  const { library, load, uploads, add, cancel } = useDocuments();
  const [choice, setChoice] = useState(initial);
  const [attached, setAttached] = useState<readonly string[]>([]);

  useEffect(() => {
    load();
  }, [load]);

  const attach = useCallback(
    (files: readonly File[]) => {
      const keys = add(files, {
        onReady: (document, key) => {
          setChoice((current) => withAttached(current, document.id));
          setAttached((current) => current.filter((item) => item !== key));
        },
      });
      setAttached((current) => [...current, ...keys]);
    },
    [add],
  );

  const dismissAttachment = useCallback(
    (key: string) => {
      cancel(key);
      setAttached((current) => current.filter((item) => item !== key));
    },
    [cancel],
  );

  const attachments = attached.flatMap((key) => uploads.filter((upload) => upload.key === key));
  return {
    // Documents and knowledge bases deleted meanwhile drop out.
    choice:
      library.status === 'ready'
        ? pruneChoice(choice, library.documents, library.knowledgeBases)
        : choice,
    setChoice,
    attach,
    attachments,
    dismissAttachment,
    adding: attachments.some(active),
  };
}

type Mode = 'off' | 'all' | 'chosen';

/** The attach button and the Docs menu, at the start of the message box's bottom row. */
export function DocsControls({
  docs,
  disabled = false,
  beside,
  onAttach = docs.attach,
  accept = ACCEPTED_EXTENSIONS,
}: {
  readonly docs: DocsState;
  readonly disabled?: boolean;
  /** Other switches, between the attach button and the Docs menu (UI_DESIGN §3: Web). */
  readonly beside?: ReactNode;
  /** What picked files go to: documents, unless pictures can be attached too. */
  readonly onAttach?: (files: readonly File[]) => void;
  /** The file picker's types. */
  readonly accept?: string;
}) {
  const { library, reload } = useDocuments();
  const picker = useRef<HTMLInputElement>(null);
  const { choice, setChoice } = docs;
  const mode: Mode = choice === null ? 'off' : choice.scope;
  const ready = library.status === 'ready' ? library : null;
  const answerable = ready?.documents.filter((document) => document.status === 'ready') ?? [];
  const chooseFile = () => {
    picker.current?.click();
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="rounded-full text-muted-foreground"
        aria-label="Attach files"
        disabled={disabled}
        onClick={chooseFile}
      >
        <PaperclipIcon aria-hidden="true" />
      </Button>
      <input
        ref={picker}
        type="file"
        multiple
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        aria-label="Choose files to attach"
        onChange={(event) => {
          const { files } = event.target;
          if (files && files.length > 0) onAttach(Array.from(files));
          event.target.value = '';
        }}
      />
      {beside}
      {/* Not modal, like the model picker: a modal menu hides the page from screen readers. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={docsLabel(choice)}
            className={cn(
              'h-8 shrink-0 gap-1.5 rounded-full px-2.5 text-[13px] font-normal text-muted-foreground',
              choice !== null && 'bg-primary/10 text-accent-text hover:bg-primary/15',
            )}
          >
            <LibraryBigIcon aria-hidden="true" />
            {/* A phone's narrow row shows the icon; the button's label still says it. */}
            <span className="max-sm:hidden">Docs</span>
            <ChevronDownIcon aria-hidden="true" className="size-3.5 opacity-70" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          className="w-80 max-w-[calc(100vw-2rem)] bg-surface-2/72 p-1.5 inset-shadow-[0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-lg"
        >
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            Answer from your documents
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(next) => {
              if (next === 'off') setChoice(null);
              if (next === 'all') setChoice({ scope: 'all' });
            }}
          >
            <DropdownMenuRadioItem value="off">Off</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="all">All documents</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="chosen" disabled={mode !== 'chosen'}>
              Only those ticked below
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>

          {library.status === 'loading' || library.status === 'idle' ? (
            <p
              role="status"
              className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground"
            >
              <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
              Loading your documents…
            </p>
          ) : null}
          {library.status === 'failed' ? (
            <>
              <p className="px-2 pt-2 pb-1 text-xs text-muted-foreground">
                Your documents couldn’t be loaded.
              </p>
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault();
                  reload();
                }}
              >
                <RotateCwIcon aria-hidden="true" />
                Try again
              </DropdownMenuItem>
            </>
          ) : null}
          {ready && ready.knowledgeBases.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                Knowledge bases
              </DropdownMenuLabel>
              {ready.knowledgeBases.map((base) => (
                <DropdownMenuCheckboxItem
                  key={base.id}
                  checked={choice?.scope === 'chosen' && choice.knowledgeBaseIds.includes(base.id)}
                  // Stay open, to tick several.
                  onSelect={(event) => {
                    event.preventDefault();
                  }}
                  onCheckedChange={(checked) => {
                    setChoice(withKnowledgeBase(choice, base.id, checked));
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{base.name}</span>
                  <span className="shrink-0 text-xs text-subtle-foreground tabular-nums">
                    {base.documentIds.length.toLocaleString()}
                  </span>
                </DropdownMenuCheckboxItem>
              ))}
            </>
          ) : null}
          {ready ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
                Documents
              </DropdownMenuLabel>
              {answerable.length === 0 ? (
                <p className="px-2 pb-1.5 text-xs text-muted-foreground">
                  None ready yet. Attach a file to answer from it.
                </p>
              ) : (
                answerable.map((document) => (
                  <DropdownMenuCheckboxItem
                    key={document.id}
                    checked={choice?.scope === 'chosen' && choice.documentIds.includes(document.id)}
                    onSelect={(event) => {
                      event.preventDefault();
                    }}
                    onCheckedChange={(checked) => {
                      setChoice(withDocument(choice, document.id, checked));
                    }}
                  >
                    <span className="truncate">{document.title}</span>
                  </DropdownMenuCheckboxItem>
                ))
              )}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={chooseFile}>
            <PaperclipIcon aria-hidden="true" />
            Attach files…
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href="/knowledge">
              <SettingsIcon aria-hidden="true" />
              Manage documents
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** What Docs answers from and the files being attached, above where the message is written. */
export function DocsChips({ docs }: { readonly docs: DocsState }) {
  const { library } = useDocuments();
  const { choice, setChoice, attachments, dismissAttachment } = docs;
  if (choice === null && attachments.length === 0) return null;
  const ready = library.status === 'ready' ? library : null;
  const documentTitle = (id: string) =>
    ready?.documents.find((document) => document.id === id)?.title ?? 'A document';
  const baseName = (id: string) =>
    ready?.knowledgeBases.find((base) => base.id === id)?.name ?? 'A knowledge base';
  const problems = attachments.filter(
    (upload) => upload.status === 'failed' || upload.status === 'paused',
  );

  return (
    <div className="px-3 pt-3">
      <ul aria-label="Answered from" className="flex flex-wrap gap-1.5">
        {choice?.scope === 'all' ? (
          <Chip
            icon={<LibraryBigIcon aria-hidden="true" />}
            label="All documents"
            removeLabel="Stop answering from documents"
            onRemove={() => {
              setChoice(null);
            }}
          />
        ) : null}
        {choice?.scope === 'chosen'
          ? choice.knowledgeBaseIds.map((id) => (
              <Chip
                key={id}
                icon={<LibraryIcon aria-hidden="true" />}
                label={baseName(id)}
                removeLabel={`Don’t answer from ${baseName(id)}`}
                onRemove={() => {
                  setChoice(withKnowledgeBase(choice, id, false));
                }}
              />
            ))
          : null}
        {choice?.scope === 'chosen'
          ? choice.documentIds.map((id) => (
              <Chip
                key={id}
                icon={<FileTextIcon aria-hidden="true" />}
                label={documentTitle(id)}
                removeLabel={`Don’t answer from ${documentTitle(id)}`}
                onRemove={() => {
                  setChoice(withDocument(choice, id, false));
                }}
              />
            ))
          : null}
        {attachments.map((upload) => (
          <AttachmentChip
            key={upload.key}
            upload={upload}
            onDismiss={() => {
              dismissAttachment(upload.key);
            }}
          />
        ))}
      </ul>
      {problems.length > 0 ? (
        <div role="alert" className="mt-1.5 text-xs text-destructive-text">
          {problems.map((upload) => (
            <p key={upload.key}>
              {upload.name}: {upload.message}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Chip({
  icon,
  label,
  removeLabel,
  onRemove,
  tone = 'normal',
  detail,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly removeLabel: string;
  readonly onRemove: () => void;
  readonly tone?: 'normal' | 'problem';
  readonly detail?: string;
}) {
  return (
    <li
      className={cn(
        'flex h-7 max-w-64 items-center gap-1.5 rounded-full border bg-surface-3/60 pr-0.5 pl-2.5 text-xs [&_svg]:size-3.5 [&_svg]:shrink-0',
        tone === 'problem'
          ? 'border-destructive/40 text-destructive'
          : 'border-border text-foreground [&>svg]:text-accent-text',
      )}
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      {detail ? (
        <span className="shrink-0 text-subtle-foreground tabular-nums">{detail}</span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="size-6 rounded-full"
        aria-label={removeLabel}
        onClick={onRemove}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </li>
  );
}

function AttachmentChip({
  upload,
  onDismiss,
}: {
  readonly upload: UploadItem;
  readonly onDismiss: () => void;
}) {
  if (active(upload)) {
    const percent = upload.progress ? Math.round(addFraction(upload.progress) * 100) : 0;
    return (
      <Chip
        icon={<LoaderCircleIcon aria-hidden="true" className="animate-spin" />}
        label={upload.name}
        detail={`${percent.toLocaleString()}%`}
        removeLabel={`Stop adding ${upload.name}`}
        onRemove={onDismiss}
      />
    );
  }
  return (
    <Chip
      icon={<FileTextIcon aria-hidden="true" />}
      label={upload.name}
      tone="problem"
      detail={upload.status === 'paused' ? 'paused' : 'not added'}
      removeLabel={`Take ${upload.name} away`}
      onRemove={onDismiss}
    />
  );
}
