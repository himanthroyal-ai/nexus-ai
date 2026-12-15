'use client';

import type { DocumentItem, DocumentList, KnowledgeBase, KnowledgeBasePatch } from '@nexus/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError } from '@/lib/api';
import {
  createKnowledgeBase,
  deleteDocument,
  deleteKnowledgeBase,
  listDocuments,
  listKnowledgeBases,
  renameDocument,
  setInKnowledgeBase,
  updateKnowledgeBase,
} from '@/lib/documents/api';
import type { UploadStatus } from '@/lib/documents/labels';
import { forgetDocumentFile } from '@/lib/documents/file-cache';
import { addDocument, addFailureMessage, type AddProgress } from '@/lib/documents/upload';

/** A file being added, or just added. */
export interface UploadItem {
  /** This page's own id for it. */
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly status: UploadStatus;
  readonly progress: AddProgress | null;
  /** Why it failed or paused, in words for the person. */
  readonly message: string | null;
  /** The document it became, once the server started it. */
  readonly document: DocumentItem | null;
  /** The same file was added before. */
  readonly existed: boolean;
}

export type Library =
  | { readonly status: 'idle' | 'loading' }
  | { readonly status: 'failed'; readonly error: unknown }
  | {
      readonly status: 'ready';
      readonly documents: readonly DocumentItem[];
      readonly limits: DocumentList['limits'];
      readonly knowledgeBases: readonly KnowledgeBase[];
      readonly knowledgeBaseLimit: number;
    };

type ReadyLibrary = Extract<Library, { status: 'ready' }>;

export interface AddOptions {
  /** Called once a file is ready to answer from, even when the page that added it has gone. */
  readonly onReady?: (document: DocumentItem, key: string) => void;
}

interface DocumentsContextValue {
  readonly library: Library;
  /** Loads the library the first time a screen needs it. */
  readonly load: () => void;
  /** Loads it again: after a failure, or to catch up with changes made elsewhere. */
  readonly reload: () => void;
  readonly uploads: readonly UploadItem[];
  /** Adds files one after another; returns their keys in `uploads`. */
  readonly add: (files: readonly File[], options?: AddOptions) => string[];
  readonly cancel: (key: string) => void;
  readonly dismiss: (key: string) => void;
  /** Each resolves to a problem to show, or null once done. */
  readonly rename: (document: DocumentItem, title: string) => Promise<string | null>;
  readonly remove: (document: DocumentItem) => Promise<string | null>;
  readonly createKnowledgeBase: (
    name: string,
    description: string | null,
  ) => Promise<KnowledgeBase | string>;
  readonly updateKnowledgeBase: (
    knowledgeBase: KnowledgeBase,
    patch: KnowledgeBasePatch,
  ) => Promise<string | null>;
  readonly deleteKnowledgeBase: (knowledgeBase: KnowledgeBase) => Promise<string | null>;
  readonly setInKnowledgeBase: (
    knowledgeBase: KnowledgeBase,
    document: DocumentItem,
    inside: boolean,
  ) => Promise<string | null>;
}

const DocumentsContext = createContext<DocumentsContextValue | null>(null);

/** The server's own words when it gave any (a limit reached, say), else `fallback`. */
function problem(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.body ? error.body.message : fallback;
}

/** A document first, or in its place when it is there already. */
function upsert(documents: readonly DocumentItem[], document: DocumentItem): DocumentItem[] {
  return documents.some((item) => item.id === document.id)
    ? documents.map((item) => (item.id === document.id ? document : item))
    : [document, ...documents];
}

let uploadCount = 0;

/** Read anew each time: a signal checked before an `await` may abort during it. */
const cancelled = (signal: AbortSignal): boolean => signal.aborted;

/**
 * The signed-in user's documents and knowledge bases, shared by the Knowledge page and the
 * message box, with the files being added. Files are added one at a time, as the API indexes
 * one batch at a time per person's document; they keep going while the person moves between
 * pages.
 */
export function DocumentsProvider({ children }: { readonly children: ReactNode }) {
  const [library, setLibrary] = useState<Library>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const [uploads, setUploads] = useState<readonly UploadItem[]>([]);
  const queue = useRef<{ key: string; file: File }[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const readyHandlers = useRef(new Map<string, NonNullable<AddOptions['onReady']>>());
  const pumping = useRef(false);

  useEffect(() => {
    if (attempt === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([listDocuments({ signal }), listKnowledgeBases({ signal })]).then(
      ([documents, knowledgeBases]) => {
        setLibrary({
          status: 'ready',
          documents: documents.documents,
          limits: documents.limits,
          knowledgeBases: knowledgeBases.knowledgeBases,
          knowledgeBaseLimit: knowledgeBases.limit,
        });
      },
      (error: unknown) => {
        // A refresh that fails keeps what is shown.
        if (!signal.aborted) {
          setLibrary((current) =>
            current.status === 'ready' ? current : { status: 'failed', error },
          );
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  // Signing out ends every file being added.
  useEffect(() => {
    const running = controllers.current;
    return () => {
      for (const controller of running.values()) controller.abort();
    };
  }, []);

  const idle = library.status === 'idle';
  const load = useCallback(() => {
    if (!idle) return;
    setLibrary({ status: 'loading' });
    setAttempt((count) => count + 1);
  }, [idle]);

  const reload = useCallback(() => {
    setLibrary((current) => (current.status === 'ready' ? current : { status: 'loading' }));
    setAttempt((count) => count + 1);
  }, []);

  const change = useCallback((update: (ready: ReadyLibrary) => ReadyLibrary) => {
    setLibrary((current) => (current.status === 'ready' ? update(current) : current));
  }, []);

  const changeUpload = useCallback((key: string, fields: Partial<UploadItem>) => {
    setUploads((current) =>
      current.map((upload) => (upload.key === key ? { ...upload, ...fields } : upload)),
    );
  }, []);

  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      for (let next = queue.current.shift(); next; next = queue.current.shift()) {
        const { key, file } = next;
        const controller = controllers.current.get(key);
        if (!controller || controller.signal.aborted) continue;
        changeUpload(key, { status: 'adding' });
        try {
          const outcome = await addDocument(file, {
            signal: controller.signal,
            onProgress: (progress) => {
              changeUpload(key, { progress });
            },
          });
          change((ready) => ({ ...ready, documents: upsert(ready.documents, outcome.document) }));
          changeUpload(
            key,
            outcome.kind === 'ready'
              ? { status: 'ready', document: outcome.document, existed: outcome.existed }
              : { status: 'paused', document: outcome.document, message: outcome.reason },
          );
          if (outcome.kind === 'ready') readyHandlers.current.get(key)?.(outcome.document, key);
        } catch (error) {
          if (cancelled(controller.signal)) {
            changeUpload(key, { status: 'cancelled', message: null });
          } else {
            changeUpload(key, { status: 'failed', message: addFailureMessage(error) });
          }
          // The server may hold an unfinished document now, or no longer one.
          setAttempt((count) => (count === 0 ? count : count + 1));
        } finally {
          controllers.current.delete(key);
          readyHandlers.current.delete(key);
        }
      }
    } finally {
      pumping.current = false;
    }
  }, [change, changeUpload]);

  const add = useCallback(
    (files: readonly File[], options: AddOptions = {}) => {
      const added = files.map((file) => {
        uploadCount += 1;
        const key = `upload-${String(uploadCount)}`;
        controllers.current.set(key, new AbortController());
        if (options.onReady) readyHandlers.current.set(key, options.onReady);
        queue.current.push({ key, file });
        return {
          key,
          name: file.name,
          size: file.size,
          status: 'queued',
          progress: null,
          message: null,
          document: null,
          existed: false,
        } satisfies UploadItem;
      });
      setUploads((current) => [...current, ...added]);
      void pump();
      return added.map((upload) => upload.key);
    },
    [pump],
  );

  const cancel = useCallback(
    (key: string) => {
      const controller = controllers.current.get(key);
      if (!controller) return;
      controller.abort(new DOMException('Cancelled.', 'AbortError'));
      // One still waiting in line never started: it is cancelled at once.
      if (queue.current.some((item) => item.key === key)) {
        queue.current = queue.current.filter((item) => item.key !== key);
        controllers.current.delete(key);
        readyHandlers.current.delete(key);
        changeUpload(key, { status: 'cancelled' });
      }
    },
    [changeUpload],
  );

  const dismiss = useCallback((key: string) => {
    setUploads((current) => current.filter((upload) => upload.key !== key));
  }, []);

  const rename = useCallback(
    async (document: DocumentItem, title: string) => {
      try {
        const next = await renameDocument(document.id, title);
        change((ready) => ({ ...ready, documents: upsert(ready.documents, next) }));
        return null;
      } catch (error) {
        return problem(error, 'The document couldn’t be renamed. Try again.');
      }
    },
    [change],
  );

  const remove = useCallback(
    async (document: DocumentItem) => {
      try {
        await deleteDocument(document.id);
      } catch (error) {
        // Deleted already, in another tab say: the same outcome.
        if (!(error instanceof ApiError && error.status === 404)) {
          return problem(error, 'The document couldn’t be deleted. Try again.');
        }
      }
      void forgetDocumentFile(document.id);
      change((ready) => ({
        ...ready,
        documents: ready.documents.filter((item) => item.id !== document.id),
        knowledgeBases: ready.knowledgeBases.map((base) => ({
          ...base,
          documentIds: base.documentIds.filter((id) => id !== document.id),
        })),
      }));
      return null;
    },
    [change],
  );

  const makeKnowledgeBase = useCallback(
    async (name: string, description: string | null) => {
      try {
        const made = await createKnowledgeBase({ name, description });
        change((ready) => ({ ...ready, knowledgeBases: [made, ...ready.knowledgeBases] }));
        return made;
      } catch (error) {
        return problem(error, 'The knowledge base couldn’t be made. Try again.');
      }
    },
    [change],
  );

  const changeKnowledgeBase = useCallback(
    async (knowledgeBase: KnowledgeBase, patch: KnowledgeBasePatch) => {
      try {
        const next = await updateKnowledgeBase(knowledgeBase.id, patch);
        change((ready) => ({
          ...ready,
          knowledgeBases: ready.knowledgeBases.map((base) => (base.id === next.id ? next : base)),
        }));
        return null;
      } catch (error) {
        return problem(error, 'The knowledge base couldn’t be changed. Try again.');
      }
    },
    [change],
  );

  const removeKnowledgeBase = useCallback(
    async (knowledgeBase: KnowledgeBase) => {
      try {
        await deleteKnowledgeBase(knowledgeBase.id);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) {
          return problem(error, 'The knowledge base couldn’t be deleted. Try again.');
        }
      }
      change((ready) => ({
        ...ready,
        knowledgeBases: ready.knowledgeBases.filter((base) => base.id !== knowledgeBase.id),
      }));
      return null;
    },
    [change],
  );

  const setMembership = useCallback(
    async (knowledgeBase: KnowledgeBase, document: DocumentItem, inside: boolean) => {
      const apply = (member: boolean) => {
        change((ready) => ({
          ...ready,
          knowledgeBases: ready.knowledgeBases.map((base) => {
            if (base.id !== knowledgeBase.id) return base;
            const others = base.documentIds.filter((id) => id !== document.id);
            return { ...base, documentIds: member ? [...others, document.id] : others };
          }),
        }));
      };
      apply(inside);
      try {
        await setInKnowledgeBase(knowledgeBase.id, document.id, inside);
        return null;
      } catch (error) {
        apply(!inside);
        return problem(
          error,
          inside
            ? 'The document couldn’t be put in the knowledge base. Try again.'
            : 'The document couldn’t be taken out of the knowledge base. Try again.',
        );
      }
    },
    [change],
  );

  const value = useMemo<DocumentsContextValue>(
    () => ({
      library,
      load,
      reload,
      uploads,
      add,
      cancel,
      dismiss,
      rename,
      remove,
      createKnowledgeBase: makeKnowledgeBase,
      updateKnowledgeBase: changeKnowledgeBase,
      deleteKnowledgeBase: removeKnowledgeBase,
      setInKnowledgeBase: setMembership,
    }),
    [
      library,
      load,
      reload,
      uploads,
      add,
      cancel,
      dismiss,
      rename,
      remove,
      makeKnowledgeBase,
      changeKnowledgeBase,
      removeKnowledgeBase,
      setMembership,
    ],
  );

  return <DocumentsContext.Provider value={value}>{children}</DocumentsContext.Provider>;
}

export function useDocuments(): DocumentsContextValue {
  const value = useContext(DocumentsContext);
  if (!value) throw new Error('useDocuments must be used inside DocumentsProvider');
  return value;
}
