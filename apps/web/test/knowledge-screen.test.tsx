// @vitest-environment happy-dom
import type { DocumentItem, KnowledgeBase } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentsProvider } from '@/components/documents/documents-provider';
import { KnowledgeScreen } from '@/components/documents/knowledge-screen';
import { ApiError } from '@/lib/api';
import type * as DocumentsApiModule from '@/lib/documents/api';
import type { AddOutcome } from '@/lib/documents/upload';
import type * as UploadModule from '@/lib/documents/upload';

const api = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  listKnowledgeBases: vi.fn(),
  createKnowledgeBase: vi.fn(),
  setInKnowledgeBase: vi.fn(),
  deleteDocument: vi.fn(),
  renameDocument: vi.fn(),
  listPassages: vi.fn(),
}));
vi.mock('@/lib/documents/api', async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentsApiModule>()),
  ...api,
}));
vi.mock('@/components/auth/auth-provider', () => ({
  useAuth: () => ({ state: { status: 'signed_in', user: { id: 'user-1' } } }),
}));
// The page view of a PDF: opened, never drawn here.
const files = vi.hoisted(() => ({ documentFile: vi.fn(), forgetDocumentFile: vi.fn() }));
vi.mock('@/lib/documents/file-cache', () => files);
const upload = vi.hoisted(() => ({ addDocument: vi.fn() }));
vi.mock('@/lib/documents/upload', async (importOriginal) => ({
  ...(await importOriginal<typeof UploadModule>()),
  ...upload,
}));

const doc = (n: number, title: string, fields: Partial<DocumentItem> = {}): DocumentItem => ({
  id: `00000000-0000-4000-8000-00000000000${String(n)}`,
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
const HANDBOOK = doc(1, 'handbook');
const NOTES = doc(2, 'notes', { mimeType: 'text/plain', pageCount: null, sizeBytes: 747 });
const LIMITS = { documents: 25, chunks: 3_000, storageBytes: 52_428_800, chunksPerDay: 1_000 };
const base = (fields: Partial<KnowledgeBase> = {}): KnowledgeBase => ({
  id: '00000000-0000-4000-8000-0000000000b1',
  name: 'Makerspace',
  description: 'Rules and fees',
  documentIds: [],
  createdAt: '2026-12-13T04:00:00.000Z',
  updatedAt: '2026-12-13T04:00:00.000Z',
  ...fields,
});

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderScreen(props: Parameters<typeof KnowledgeScreen>[0] = {}) {
  return render(
    <DocumentsProvider>
      <KnowledgeScreen {...props} />
    </DocumentsProvider>,
  );
}

function chooseFiles(container: HTMLElement, files: File[]) {
  const input = container.querySelector<HTMLInputElement>('input[type=file]');
  if (!input) throw new Error('No file input');
  fireEvent.change(input, { target: { files } });
}

const file = (name: string) => new File(['Some text'], name, { type: 'text/plain' });
const status = () => screen.getByRole('status');
const documentList = () =>
  within(screen.getByRole('region', { name: /^Documents/ })).queryAllByRole('listitem');

function openMenu(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
}

beforeEach(() => {
  api.listDocuments.mockResolvedValue({ documents: [NOTES, HANDBOOK], limits: LIMITS });
  api.listKnowledgeBases.mockResolvedValue({ knowledgeBases: [], limit: 50 });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('KnowledgeScreen', () => {
  it('lists the documents with what they use, or says there are none', async () => {
    renderScreen();
    expect(await screen.findByRole('button', { name: 'handbook: show its passages' })).toBeTruthy();
    expect(screen.getByText('PDF · 3 pages · 3 passages · 4 KB', { exact: false })).toBeTruthy();
    expect(
      screen.getByText('2 of 25 documents · 6 of 3,000 passages · 5 KB of 50 MB'),
    ).toBeTruthy();
    cleanup();

    api.listDocuments.mockResolvedValue({ documents: [], limits: LIMITS });
    renderScreen();
    expect(await screen.findByText('No documents yet')).toBeTruthy();
  });

  it('offers to try again when the documents can’t be loaded', async () => {
    api.listDocuments.mockRejectedValueOnce(new Error('offline'));
    renderScreen();
    expect(await screen.findByText('Your documents couldn’t be loaded.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'notes: show its passages' })).toBeTruthy();
    expect(api.listDocuments).toHaveBeenCalledTimes(2);
  });

  it('adds files one after another and says how each went', async () => {
    const first = deferred<AddOutcome>();
    upload.addDocument
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('offline'));
    const FEES = doc(3, 'fees');
    // A failure loads the list again: the server may hold an unfinished document now.
    api.listDocuments
      .mockResolvedValueOnce({ documents: [NOTES, HANDBOOK], limits: LIMITS })
      .mockResolvedValue({ documents: [FEES, NOTES, HANDBOOK], limits: LIMITS });
    const { container } = renderScreen();
    await screen.findByRole('button', { name: 'handbook: show its passages' });

    chooseFiles(container, [file('fees.txt'), file('rules.txt')]);
    expect(status().textContent).toBe('Adding 2 files…');
    expect(screen.getByText('Starting…')).toBeTruthy();
    expect(upload.addDocument).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Waiting for the files before it')).toBeTruthy();

    first.resolve({ kind: 'ready', document: FEES, existed: false });
    expect(await screen.findByText('Added and ready to answer from')).toBeTruthy();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(upload.addDocument).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toMatch(/couldn’t be added/);
    expect(status().textContent).toBe('Finished adding files: 1 ready, 1 couldn’t be added.');
    // The new document is listed first.
    await waitFor(() => {
      expect(api.listDocuments).toHaveBeenCalledTimes(2);
    });
    expect(documentList()).toHaveLength(3);
    expect(documentList()[0]?.textContent).toMatch(/^fees/);
  });

  it('cancels a file still waiting its turn without starting it', async () => {
    const first = deferred<AddOutcome>();
    upload.addDocument.mockReturnValueOnce(first.promise);
    const { container } = renderScreen();
    await screen.findByRole('button', { name: 'handbook: show its passages' });

    chooseFiles(container, [file('fees.txt'), file('rules.txt')]);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel\s+adding rules\.txt$/ }));
    expect(await screen.findByText('Cancelled')).toBeTruthy();

    first.resolve({ kind: 'ready', document: doc(3, 'fees'), existed: false });
    await waitFor(() => {
      expect(status().textContent).toBe('Finished adding files: 1 ready, 1 cancelled.');
    });
    expect(upload.addDocument).toHaveBeenCalledTimes(1);
  });

  it('makes a knowledge base, puts a document in it and shows only its documents', async () => {
    const made = base();
    api.createKnowledgeBase.mockResolvedValue(made);
    api.setInKnowledgeBase.mockResolvedValue(undefined);
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'New knowledge base' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Makerspace' } });
    fireEvent.change(screen.getByLabelText(/^Description/), {
      target: { value: 'Rules and fees' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Make it' }));
    expect(await screen.findByText('Made the knowledge base “Makerspace”.')).toBeTruthy();
    expect(api.createKnowledgeBase).toHaveBeenCalledWith({
      name: 'Makerspace',
      description: 'Rules and fees',
    });

    openMenu('Actions for handbook');
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Makerspace' }));
    await waitFor(() => {
      expect(api.setInKnowledgeBase).toHaveBeenCalledWith(made.id, HANDBOOK.id, true);
    });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Makerspace: show only its documents' }));
    expect(screen.getByRole('heading', { name: 'Documents in “Makerspace”' })).toBeTruthy();
    expect(documentList()).toHaveLength(1);
    expect(screen.getByText('1 document · Rules and fees')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all documents' }));
    expect(documentList()).toHaveLength(2);
  });

  it('takes a document back out of a knowledge base the server refused it into', async () => {
    api.listKnowledgeBases.mockResolvedValue({ knowledgeBases: [base()], limit: 50 });
    api.setInKnowledgeBase.mockRejectedValue(new ApiError(500, null, 'trace'));
    renderScreen();
    await screen.findByRole('button', { name: 'handbook: show its passages' });
    openMenu('Actions for handbook');
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Makerspace' }));
    expect(
      await screen.findByText('The document couldn’t be put in the knowledge base. Try again.'),
    ).toBeTruthy();
    expect(screen.getByText('0 documents · Rules and fees')).toBeTruthy();
  });

  it('deletes a document only after asking', async () => {
    api.deleteDocument.mockResolvedValue(undefined);
    renderScreen();
    await screen.findByRole('button', { name: 'notes: show its passages' });
    openMenu('Actions for notes');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Delete “notes”?')).toBeTruthy();
    expect(api.deleteDocument).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Deleted “notes”.')).toBeTruthy();
    expect(api.deleteDocument).toHaveBeenCalledWith(NOTES.id);
    // Its file goes from this browser too.
    expect(files.forgetDocumentFile).toHaveBeenCalledWith(NOTES.id);
    expect(documentList()).toHaveLength(1);
  });

  it('shows a document’s passages', async () => {
    api.listPassages.mockResolvedValue({
      passages: [
        {
          ordinal: 0,
          content: 'Anyone aged 16 or over can join.',
          headingPath: 'Membership',
          pageStart: 1,
          pageEnd: 1,
          tokenCount: 9,
          flagged: false,
        },
      ],
      total: 1,
    });
    files.documentFile.mockReturnValue(new Promise(() => undefined));
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'handbook: show its passages' }));
    const sheet = await screen.findByRole('dialog');
    // A PDF opens at its first page, drawn; its passages are a tab away.
    expect(within(sheet).getByText('Opening…')).toBeTruthy();
    expect(files.documentFile).toHaveBeenCalledWith('user-1', HANDBOOK.id, expect.anything());
    fireEvent.click(within(sheet).getByRole('button', { name: 'Passages' }));
    expect(await within(sheet).findByText('Anyone aged 16 or over can join.')).toBeTruthy();
    expect(within(sheet).getByText('Passage 1')).toBeTruthy();
    expect(api.listPassages).toHaveBeenCalledWith(
      HANDBOOK.id,
      { from: 0, limit: 20 },
      expect.anything(),
    );
  });

  it('opens with the document the palette chose, and says when it is closed', async () => {
    files.documentFile.mockReturnValue(new Promise(() => undefined));
    const onRequestDone = vi.fn();
    renderScreen({ requested: HANDBOOK.id, onRequestDone });

    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('handbook')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(onRequestDone).toHaveBeenCalledTimes(1);
  });

  it('opens no document that isn’t ready, or isn’t there', async () => {
    api.listDocuments.mockResolvedValue({
      documents: [doc(3, 'draft', { status: 'embedding' }), HANDBOOK],
      limits: LIMITS,
    });
    const { unmount } = renderScreen({ requested: doc(3, 'draft').id });
    expect(await screen.findByText('handbook')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();

    renderScreen({ requested: '00000000-0000-4000-8000-0000000000ff' });
    expect(await screen.findByText('handbook')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
