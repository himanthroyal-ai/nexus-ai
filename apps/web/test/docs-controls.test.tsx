// @vitest-environment happy-dom
import type { DocumentItem, KnowledgeBase } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocsChips, DocsControls, useDocsChoice } from '@/components/chat/docs-controls';
import { DocumentsProvider } from '@/components/documents/documents-provider';
import type * as DocumentsApiModule from '@/lib/documents/api';
import { requestScope, type DocsChoice } from '@/lib/documents/scope';
import type { AddOutcome } from '@/lib/documents/upload';
import type * as UploadModule from '@/lib/documents/upload';

const api = vi.hoisted(() => ({ listDocuments: vi.fn(), listKnowledgeBases: vi.fn() }));
vi.mock('@/lib/documents/api', async (importOriginal) => ({
  ...(await importOriginal<typeof DocumentsApiModule>()),
  ...api,
}));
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
const BROKEN = doc(2, 'scan', { status: 'failed', error: 'no_text' });
const MAKERSPACE: KnowledgeBase = {
  id: '00000000-0000-4000-8000-0000000000b1',
  name: 'Makerspace',
  description: null,
  documentIds: [HANDBOOK.id],
  createdAt: '2026-12-13T04:00:00.000Z',
  updatedAt: '2026-12-13T04:00:00.000Z',
};
const LIMITS = { documents: 25, chunks: 3_000, storageBytes: 52_428_800, chunksPerDay: 1_000 };

function Harness({ initial = null }: { readonly initial?: DocsChoice | null }) {
  const docs = useDocsChoice(initial);
  return (
    <>
      <DocsChips docs={docs} />
      <DocsControls docs={docs} />
      <output data-testid="scope">{JSON.stringify(requestScope(docs.choice) ?? null)}</output>
      <output data-testid="adding">{String(docs.adding)}</output>
    </>
  );
}

function renderHarness(initial: DocsChoice | null = null) {
  return render(
    <DocumentsProvider>
      <Harness initial={initial} />
    </DocumentsProvider>,
  );
}

const scope = () => JSON.parse(screen.getByTestId('scope').textContent) as unknown;

async function openMenu(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
  return screen.findByRole('menu');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  api.listDocuments.mockResolvedValue({ documents: [HANDBOOK, BROKEN], limits: LIMITS });
  api.listKnowledgeBases.mockResolvedValue({ knowledgeBases: [MAKERSPACE], limit: 50 });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('Docs in the message box', () => {
  it('starts off and offers the ready documents and the knowledge bases', async () => {
    renderHarness();
    expect(scope()).toBeNull();
    const menu = await openMenu('Docs: off');
    await within(menu).findByRole('menuitemcheckbox', { name: 'handbook' });
    expect(within(menu).getByRole('menuitemcheckbox', { name: /Makerspace/ })).toBeTruthy();
    // A failed document can't answer anything.
    expect(within(menu).queryByRole('menuitemcheckbox', { name: 'scan' })).toBeNull();
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Off' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('answers from what is ticked, and the chip takes it away again', async () => {
    renderHarness();
    const menu = await openMenu('Docs: off');
    fireEvent.click(await within(menu).findByRole('menuitemcheckbox', { name: 'handbook' }));
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /Makerspace/ }));
    expect(scope()).toEqual({
      scope: 'chosen',
      documentIds: [HANDBOOK.id],
      knowledgeBaseIds: [MAKERSPACE.id],
    });
    expect(screen.getByRole('button', { name: 'Docs: 2 chosen' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Don’t answer from Makerspace' }));
    fireEvent.click(screen.getByRole('button', { name: 'Don’t answer from handbook' }));
    expect(scope()).toBeNull();
    expect(screen.queryByRole('list', { name: 'Answered from' })).toBeNull();
  });

  it('answers from every document when asked', async () => {
    renderHarness();
    const menu = await openMenu('Docs: off');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'All documents' }));
    expect(scope()).toEqual({ scope: 'all' });
    expect(screen.getByText('All documents')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop answering from documents' }));
    expect(scope()).toBeNull();
  });

  it('waits for an attached file, then answers from it', async () => {
    const added = deferred<AddOutcome>();
    upload.addDocument.mockReturnValueOnce(added.promise);
    const { container } = renderHarness();
    const input = container.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('No file input');
    fireEvent.change(input, { target: { files: [new File(['Fees'], 'fees.txt')] } });

    expect(await screen.findByRole('button', { name: 'Stop adding fees.txt' })).toBeTruthy();
    expect(screen.getByTestId('adding').textContent).toBe('true');
    expect(scope()).toBeNull();

    const fees = doc(3, 'fees', { mimeType: 'text/plain' });
    added.resolve({ kind: 'ready', document: fees, existed: false });
    expect(await screen.findByRole('button', { name: 'Don’t answer from fees' })).toBeTruthy();
    expect(screen.getByTestId('adding').textContent).toBe('false');
    expect(scope()).toEqual({ scope: 'chosen', documentIds: [fees.id], knowledgeBaseIds: [] });
  });

  it('says why an attached file wasn’t added, until it is taken away', async () => {
    upload.addDocument.mockRejectedValueOnce(new Error('offline'));
    const { container } = renderHarness();
    const input = container.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('No file input');
    fireEvent.change(input, { target: { files: [new File(['Fees'], 'fees.txt')] } });

    expect((await screen.findByRole('alert')).textContent).toMatch(/^fees\.txt: .*couldn’t/);
    expect(screen.getByTestId('adding').textContent).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Take fees.txt away' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops a chosen document that was deleted meanwhile', async () => {
    renderHarness({
      scope: 'chosen',
      documentIds: ['00000000-0000-4000-8000-000000000009', HANDBOOK.id],
      knowledgeBaseIds: [],
    });
    await waitFor(() => {
      expect(scope()).toEqual({
        scope: 'chosen',
        documentIds: [HANDBOOK.id],
        knowledgeBaseIds: [],
      });
    });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
});
