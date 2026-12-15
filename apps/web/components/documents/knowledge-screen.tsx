'use client';

import type { DocumentItem, KnowledgeBase } from '@nexus/shared';
import { LibraryBigIcon, UploadIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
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
import { documentFileUrl } from '@/lib/documents/api';
import { ACCEPTED_EXTENSIONS, documentFacts, uploadsText, usageText } from '@/lib/documents/labels';
import { cn } from '@/lib/utils';
import { DocumentRow } from './document-row';
import { DocumentViewer } from './document-viewer';
import { useDocuments } from './documents-provider';
import { KnowledgeBases } from './knowledge-bases';
import { UploadList } from './upload-list';

type Confirm =
  | { readonly kind: 'document'; readonly document: DocumentItem }
  | { readonly kind: 'knowledge_base'; readonly knowledgeBase: KnowledgeBase };

/**
 * The Knowledge page (UI_DESIGN §6): the documents NEXUS answers from, with live progress while
 * files are added, their status and passages, and the knowledge bases that group them.
 */
export function KnowledgeScreen({
  requested = null,
  onRequestDone,
}: {
  /** A document to show at once: the one chosen in the search palette. */
  readonly requested?: string | null;
  /** Called when that document is closed. */
  readonly onRequestDone?: () => void;
}) {
  const documents = useDocuments();
  const { library, load } = documents;
  const [shown, setShown] = useState<string | null>(null);
  const [preview, setPreview] = useState<DocumentItem | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState('');
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    load();
  }, [load]);

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    documents.add(Array.from(files));
    // The status line follows the files from here.
    setNotice('');
  };

  const download = async (document: DocumentItem) => {
    try {
      window.location.assign(await documentFileUrl(document.id, { download: true }));
    } catch {
      setNotice('The file couldn’t be downloaded. Try again.');
    }
  };

  const confirmDelete = async () => {
    if (!confirm) return;
    setDeleting(true);
    const problem =
      confirm.kind === 'document'
        ? await documents.remove(confirm.document)
        : await documents.deleteKnowledgeBase(confirm.knowledgeBase);
    setDeleting(false);
    if (problem !== null) {
      setNotice(problem);
      return;
    }
    if (confirm.kind === 'knowledge_base' && shown === confirm.knowledgeBase.id) setShown(null);
    setNotice(
      confirm.kind === 'document'
        ? `Deleted “${confirm.document.title}”.`
        : `Deleted the knowledge base “${confirm.knowledgeBase.name}”.`,
    );
    setConfirm(null);
  };

  const beingAdded = new Set(
    documents.uploads
      .filter((upload) => upload.status === 'adding' && upload.document)
      .map((upload) => upload.document?.id),
  );
  const ready = library.status === 'ready' ? library : null;
  const shownBase = ready?.knowledgeBases.find((base) => base.id === shown) ?? null;
  // The document asked for, once the library has it and it can be read.
  const asked =
    requested === null
      ? null
      : (ready?.documents.find(
          (document) => document.id === requested && document.status === 'ready',
        ) ?? null);
  const previewed = preview ?? asked;
  const listed = ready
    ? ready.documents.filter(
        (document) => !shownBase || shownBase.documentIds.includes(document.id),
      )
    : [];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <LibraryBigIcon aria-hidden="true" className="size-5 text-accent-text" />
            Knowledge
          </h1>
          <p className="mt-1 max-w-xl text-sm text-muted-foreground">
            Documents NEXUS answers from, with numbered citations. Turn on Docs in the message box
            to use them. Files are read in your browser; their text is kept privately for you, and
            never sent to a provider that may train on it.
          </p>
        </div>
        <Button
          onClick={() => {
            picker.current?.click();
          }}
        >
          <UploadIcon aria-hidden="true" />
          Add files
        </Button>
      </div>

      <input
        ref={picker}
        type="file"
        multiple
        accept={ACCEPTED_EXTENSIONS}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          addFiles(event.target.files);
          // The same file can be chosen again, to resume it.
          event.target.value = '';
        }}
      />

      <div
        className={cn(
          'mt-6 rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground transition-colors',
          dragging && 'border-primary bg-primary/5',
        )}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          addFiles(event.dataTransfer.files);
        }}
      >
        <p>
          Drop PDF, Word (.docx), text, Markdown or CSV files here, or{' '}
          <button
            type="button"
            className="font-medium text-foreground underline underline-offset-2"
            onClick={() => {
              picker.current?.click();
            }}
          >
            choose files
          </button>
          .
        </p>
        <p className="mt-1 text-xs text-subtle-foreground">
          Up to 20 MB each. Scanned pages (pictures of text) can’t be read yet.
        </p>
      </div>

      <UploadList
        className="mt-4"
        uploads={documents.uploads}
        onCancel={documents.cancel}
        onDismiss={documents.dismiss}
      />

      <p role="status" className="mt-4 min-h-5 text-sm text-muted-foreground">
        {notice || uploadsText(documents.uploads)}
      </p>

      {ready === null && library.status !== 'failed' ? (
        <div className="mt-2 space-y-3" aria-busy="true">
          <p className="sr-only">Loading your documents…</p>
          <div className="h-16 animate-pulse rounded-lg bg-surface-2" />
          <div className="h-16 animate-pulse rounded-lg bg-surface-2" />
        </div>
      ) : ready === null ? (
        <div className="mt-2 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <p>Your documents couldn’t be loaded.</p>
          <Button className="mt-3" variant="outline" onClick={documents.reload}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <KnowledgeBases
            knowledgeBases={ready.knowledgeBases}
            limit={ready.knowledgeBaseLimit}
            shown={shown}
            onShow={setShown}
            onCreate={async (name, description) => {
              const made = await documents.createKnowledgeBase(name, description);
              if (typeof made === 'string') return made;
              setNotice(`Made the knowledge base “${made.name}”.`);
              return null;
            }}
            onUpdate={(base, name, description) =>
              documents.updateKnowledgeBase(base, { name, description })
            }
            onDelete={(knowledgeBase) => {
              setConfirm({ kind: 'knowledge_base', knowledgeBase });
            }}
          />

          <section aria-labelledby="documents-heading" className="mt-8">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2
                id="documents-heading"
                className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
              >
                {shownBase ? `Documents in “${shownBase.name}”` : 'Documents'}
              </h2>
              <p className="text-xs text-subtle-foreground tabular-nums">
                {usageText(ready.documents, ready.limits)}
              </p>
            </div>
            {shownBase ? (
              <Button
                className="mt-2"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShown(null);
                }}
              >
                Show all documents
              </Button>
            ) : null}
            {ready.documents.length === 0 ? (
              <div className="mt-3 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                <p className="font-medium text-foreground">No documents yet</p>
                <p className="mt-1">
                  Add a handbook, your notes or a spreadsheet, then ask about it with Docs on.
                </p>
              </div>
            ) : listed.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                This knowledge base has no documents yet. Use a document’s menu to put it in.
              </p>
            ) : (
              <ul className="mt-3 divide-y rounded-xl border">
                {listed.map((document) => (
                  <DocumentRow
                    key={document.id}
                    document={document}
                    knowledgeBases={ready.knowledgeBases}
                    beingAdded={beingAdded.has(document.id)}
                    onPreview={() => {
                      setPreview(document);
                    }}
                    onDownload={() => {
                      void download(document);
                    }}
                    onRename={(title) => documents.rename(document, title)}
                    onSetInKnowledgeBase={(base, inside) => {
                      void documents.setInKnowledgeBase(base, document, inside).then((problem) => {
                        if (problem !== null) setNotice(problem);
                      });
                    }}
                    onAddAgain={() => {
                      picker.current?.click();
                    }}
                    onDelete={() => {
                      setConfirm({ kind: 'document', document });
                    }}
                  />
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <DocumentViewer
        target={
          previewed && {
            documentId: previewed.id,
            title: previewed.title,
            description: `${documentFacts(previewed)}. Its passages are as NEXUS indexed them to answer from.`,
            pdf: previewed.mimeType === 'application/pdf',
          }
        }
        onClose={() => {
          setPreview(null);
          if (requested !== null) onRequestDone?.();
        }}
      />

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            {confirm?.kind === 'knowledge_base'
              ? `Delete “${confirm.knowledgeBase.name}”?`
              : `Delete “${confirm?.document.title ?? ''}”?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {confirm?.kind === 'knowledge_base'
              ? 'The knowledge base is deleted. Its documents stay in your documents.'
              : 'The document, its passages and its file are deleted. Answers that cited it ' +
                'keep only the citation numbers. This can’t be undone.'}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The Knowledge page: /knowledge?document=… opens with that document shown. */
export function KnowledgeRoute() {
  const router = useRouter();
  const requested = useSearchParams().get('document');
  return (
    <KnowledgeScreen
      requested={requested}
      onRequestDone={() => {
        router.replace('/knowledge');
      }}
    />
  );
}
