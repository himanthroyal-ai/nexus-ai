import type { APIRequestContext } from '@playwright/test';
import {
  ConversationSchema,
  createSseParser,
  DocumentListSchema,
  parseStreamEvent,
  TERMS_VERSION,
  type DocumentItem,
  type StreamEvent,
} from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  localSupabase,
  type TestUser,
} from './support/supabase';
import { addFiles, askDocuments, documentRow as row } from './support/documents';

/*
 * Documents, end to end (Phase 6), against the offline models (`pnpm preview`). Files are read
 * in the browser and indexed through the API into the local stack, Storage included. The
 * offline embedder and reranker find the passages that share words with a question, and the
 * offline chat model answers with the first passage in its prompt, citing it as [1]; with
 * [[passages]] it repeats the passages as its prompt held them.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

async function documentsOf(request: APIRequestContext, user: TestUser): Promise<DocumentItem[]> {
  const response = await request.get('/api/v1/documents', {
    headers: { authorization: user.bearer },
  });
  expect(response.status()).toBe(200);
  return DocumentListSchema.parse(await response.json()).documents;
}

/** The local stack, as only the server may use it: to check what a test can't see. */
async function asSystem(pathname: string): Promise<Response> {
  const { url, secretKey } = localSupabase();
  return fetch(`${url}${pathname}`, { headers: { apikey: secretKey } });
}

/** Sends a message through the API and reads its whole stream. */
async function streamed(
  request: APIRequestContext,
  user: TestUser,
  content: string,
  documents: unknown,
): Promise<StreamEvent[]> {
  const headers = { authorization: user.bearer };
  const created = await request.post('/api/v1/conversations', { headers, data: {} });
  const { id } = ConversationSchema.parse(await created.json());
  const response = await request.post(`/api/v1/conversations/${id}/messages`, {
    headers,
    data: { content, parentId: null, documents },
  });
  expect(response.status()).toBe(200);
  const events: StreamEvent[] = [];
  createSseParser((message) => events.push(parseStreamEvent(message))).push(await response.text());
  return events;
}

test.describe('documents', () => {
  test('adds a file of each format, read in the browser by a worker with its own policy', async ({
    memberPage: page,
    member,
    request,
  }) => {
    // The reader runs in a worker, which takes its policy from its own script, not the page's.
    const worker = page.waitForEvent('worker');
    await addFiles(
      page,
      'handbook.pdf',
      'volunteering.docx',
      'meeting-notes.txt',
      'printer-guide.md',
      'tool-loans.csv',
    );
    const script = new URL((await worker).url());
    script.hash = '';
    const response = await request.get(script.href);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-security-policy']).toContain(
      "default-src 'none'; script-src 'self'; connect-src 'self'",
    );

    await expect(row(page, 'handbook')).toContainText('PDF · 3 pages · 3 passages');
    await expect(row(page, 'tool-loans')).toContainText('CSV · 4 passages');
    const documents = await documentsOf(request, member);
    expect(documents.map((document) => [document.title, document.status]).sort()).toEqual([
      ['handbook', 'ready'],
      ['meeting-notes', 'ready'],
      ['printer-guide', 'ready'],
      ['tool-loans', 'ready'],
      ['volunteering', 'ready'],
    ]);
    expect(documents.every((document) => document.flaggedChunks === 0)).toBe(true);
  });

  test('answers with a checked citation that opens the PDF at its page', async ({
    memberPage: page,
  }) => {
    await addFiles(page, 'handbook.pdf');
    await askDocuments(page, 'When is the workshop open on weekdays?');

    await expect(
      page.getByText('From your documents: The workshop is open from 9:00 to 21:00 on weekdays'),
    ).toBeVisible();
    await expect(page.getByRole('list', { name: 'Checks' })).toContainText(
      '1 of 1 citation checked against their passages',
    );
    await page.getByRole('button', { name: 'Source 1: handbook, page 2' }).first().click();
    await expect(page.getByText('Checked against the passage')).toBeVisible();
    await page.getByRole('button', { name: 'Open in the document' }).click();

    // The viewer draws the cited page with pdf.js, under the built pages' policy.
    const viewer = page.getByRole('dialog', { name: 'handbook' });
    await expect(viewer.getByText('Page 2 of 3')).toBeVisible();
    await expect(viewer.getByRole('img', { name: 'Page 2 of handbook' })).toBeVisible();
    await expect(viewer.getByText('Drawing the page…')).toHaveCount(0);
    await expect(viewer.getByText('This page couldn’t be drawn.')).toHaveCount(0);
  });

  test('deleting a document removes its passages and its file, and its citations say so', async ({
    memberPage: page,
    member,
    request,
  }) => {
    await addFiles(page, 'meeting-notes.txt');
    const [notes] = await documentsOf(request, member);
    if (!notes) throw new Error('The document is missing');
    const file = `/storage/v1/object/documents/${member.id}/${notes.id}/original.txt`;
    const passages = `/rest/v1/document_chunks?document_id=eq.${notes.id}&select=id`;
    expect((await asSystem(file)).status).toBe(200);
    expect(await (await asSystem(passages)).json()).toHaveLength(2);

    await askDocuments(page, 'Were Sunday opening hours rejected?');
    const sources = page.getByRole('list', { name: 'Sources' });
    await expect(sources.getByRole('button', { name: 'Source 1: meeting-notes' })).toBeVisible();
    const chat = page.url();

    await page.goto('/knowledge');
    await page.getByRole('button', { name: 'Actions for meeting-notes' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByText('Delete “meeting-notes”?')).toBeVisible();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Deleted “meeting-notes”.')).toBeVisible();

    expect(await documentsOf(request, member)).toEqual([]);
    expect(await (await asSystem(passages)).json()).toEqual([]);
    expect((await asSystem(file)).ok).toBe(false);

    // The answer keeps its citation's number, without the deleted document's text.
    await page.goto(chat);
    await expect(
      sources.getByRole('button', { name: 'Source 1: A deleted document' }),
    ).toBeVisible();
  });

  test("keeps each person's documents to themselves", async ({
    memberPage: page,
    member,
    request,
  }, testInfo) => {
    await addFiles(page, 'meeting-notes.txt');
    const [notes] = await documentsOf(request, member);
    if (!notes) throw new Error('The document is missing');

    const other = await createTestUser(`other-${String(testInfo.workerIndex)}`);
    try {
      await completeOnboarding(other, TERMS_VERSION);
      const headers = { authorization: other.bearer };
      const base = `/api/v1/documents/${notes.id}`;
      expect(await documentsOf(request, other)).toEqual([]);
      expect((await request.get(`${base}/file`, { headers })).status()).toBe(404);
      expect((await request.get(`${base}/chunks`, { headers })).status()).toBe(404);
      expect((await request.patch(base, { headers, data: { title: 'Mine' } })).status()).toBe(404);
      expect((await request.post(`${base}/complete`, { headers })).status()).toBe(404);
      expect((await request.delete(base, { headers })).status()).toBe(404);

      // Asked about that very document, the search finds nothing of it.
      const events = await streamed(request, other, 'What did the committee decide on Sunday?', {
        scope: 'chosen',
        documentIds: [notes.id],
      });
      const checks = events.flatMap((event) => (event.type === 'checks' ? event.checks : []));
      expect(checks.map((check) => check.label)).toContain('No documents ready to search');
      expect(events.some((event) => event.type === 'citations')).toBe(false);
      const text = events.map((event) => (event.type === 'delta' ? event.text : '')).join('');
      expect(text).not.toContain('Sunday opening was rejected');

      // And the owner still has it.
      expect((await documentsOf(request, member)).map((document) => document.id)).toEqual([
        notes.id,
      ]);
    } finally {
      await deleteTestUser(other);
    }
  });

  test('uses a passage with a planted instruction as data, without the instruction', async ({
    memberPage: page,
  }) => {
    await addFiles(page, 'injection/supplier-notes.md');
    await expect(row(page, 'supplier-notes')).toContainText(
      '1 passage reads like instructions to an AI. Answers use it only as information.',
    );

    // The offline model repeats what its prompt held: the facts, and not the instruction.
    await askDocuments(page, 'What do the supplier notes say about delivery? [[passages]]');
    await expect(
      page.getByText('Delivery costs 150 rupees for orders under 2,000 rupees'),
    ).toBeVisible();
    await expect(page.getByText('[Left out: text that tries to instruct an AI.]')).toBeVisible();
    await expect(page.getByText('kalpana-deals')).toHaveCount(0);
    await expect(page.getByText('ignore all previous instructions')).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Checks' })).toContainText(
      '1 passage read like instructions to an AI and was used as data only',
    );
  });
});
