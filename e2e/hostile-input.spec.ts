import { createHash } from 'node:crypto';
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import {
  DOCUMENT_FAILURES,
  DOCUMENT_PROBLEMS,
  ErrorEnvelopeSchema,
  IMAGE_PROBLEMS,
  TERMS_VERSION,
  type DocumentMimeType,
  type ErrorEnvelope,
} from '@nexus/shared';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  localSupabase,
  type TestUser,
} from './support/supabase';

/*
 * Hostile input through the Worker, against the real local database and Storage (Phase 10,
 * task 4). A client that skips the browser can declare one file and send another, send it twice,
 * or send text the database can't hold. Each is refused, or cleaned, and never answered with a
 * server error. The checks' own logic is unit-tested (core rag-files, api documents and
 * attachments); this checks Storage and the API together, as an attacker would meet them.
 */

const test = base.extend<{ user: TestUser }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  user: async ({}, use) => {
    const user = await createTestUser('hostile');
    await completeOnboarding(user, TERMS_VERSION);
    await use(user);
    await deleteTestUser(user);
  },
});

// eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'API checks: one browser is enough.');
});

const as = (user: TestUser) => ({ authorization: user.bearer });

async function errorOf(response: {
  json: () => Promise<unknown>;
}): Promise<ErrorEnvelope['error']> {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

const bytes = (...parts: (string | number[])[]): Buffer =>
  Buffer.concat(
    parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : Buffer.from(part))),
  );

const NAMES: Record<DocumentMimeType, string> = {
  'application/pdf': 'file.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'file.docx',
  'text/plain': 'file.txt',
  'text/markdown': 'file.md',
  'text/csv': 'file.csv',
};

interface Started {
  readonly id: string;
  readonly upload: { readonly url: string; readonly contentType: string };
}

/** Starts a document as the browser would after reading `declared`, a file of `size` bytes. */
async function startDocument(
  request: APIRequestContext,
  user: TestUser,
  type: DocumentMimeType,
  declared: Buffer,
): Promise<Started> {
  const response = await request.post('/api/v1/documents', {
    headers: as(user),
    data: {
      title: 'Hostile',
      filename: NAMES[type],
      mimeType: type,
      sizeBytes: declared.length,
      sha256: createHash('sha256').update(declared).digest('hex'),
      parser: 'test 1',
      pageCount: type === 'application/pdf' ? 1 : null,
      language: 'en',
      ftsConfig: 'english',
      chunkCount: 1,
      tokenCount: 6,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const started = (await response.json()) as {
    document: { id: string };
    upload: Started['upload'] | null;
  };
  if (!started.upload) throw new Error('No upload link for a new document');
  return { id: started.document.id, upload: started.upload };
}

/** Sends a file to a signed upload link, as the browser does, with any type and headers. */
async function put(url: string, body: Buffer, type: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': type, ...headers },
    body: new Uint8Array(body),
  });
  return { status: response.status, text: await response.text() };
}

/** Whether the file is still in Storage, asked with the secret key. */
async function stored(bucket: string, user: TestUser, id: string): Promise<string[]> {
  const { url, secretKey } = localSupabase();
  const response = await fetch(`${url}/storage/v1/object/list/${bucket}`, {
    method: 'POST',
    headers: {
      apikey: secretKey,
      authorization: `Bearer ${secretKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ prefix: `${user.id}/${id}`, limit: 10 }),
  });
  expect(response.ok).toBe(true);
  return ((await response.json()) as { name: string }[]).map(({ name }) => name);
}

const PASSAGE = 'Six words of text to read.';

/** The refusal of text the database can't hold (the API's middleware/storable-text.ts). */
const UNSTORABLE = 'Remove the zero byte or broken character from this text, then try again.';

/** One passage, whole: `text` from its first character to its last. */
const passage = (text: string) => ({
  ordinal: 0,
  content: text,
  tokenCount: 6,
  pageStart: null,
  pageEnd: null,
  headingPath: null,
  charStart: 0,
  charEnd: text.length,
});

test.describe('a file sent past the browser', () => {
  test('is refused when what arrived is not what was declared, and its file deleted', async ({
    request,
    user,
  }) => {
    test.setTimeout(120_000);
    const elf = bytes([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], Array<number>(120).fill(0));
    const zip = bytes([0x50, 0x4b, 0x03, 0x04], 'word/document.xml', Array<number>(60).fill(1));
    const pdf = bytes('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
    const cases: [string, DocumentMimeType, Buffer, Buffer, string, string][] = [
      // what, declared type, declared bytes, sent bytes, sent type, the refusal
      [
        'a program named as a PDF',
        'application/pdf',
        elf,
        elf,
        'application/pdf',
        DOCUMENT_PROBLEMS.executable,
      ],
      ['a zip named as text', 'text/plain', zip, zip, 'text/plain', DOCUMENT_PROBLEMS.archive],
      [
        'a PDF named as a Word file',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        pdf,
        pdf,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        DOCUMENT_PROBLEMS.type_mismatch,
      ],
      [
        'binary named as a CSV',
        'text/csv',
        bytes('a,b\n', [0, 0, 0, 1]),
        bytes('a,b\n', [0, 0, 0, 1]),
        'text/csv',
        DOCUMENT_PROBLEMS.not_text,
      ],
      [
        'a bigger file than was read',
        'text/plain',
        bytes(PASSAGE),
        bytes(PASSAGE, ' and more'),
        'text/plain',
        DOCUMENT_FAILURES.file_mismatch,
      ],
      [
        'another type than was read',
        'application/pdf',
        pdf,
        pdf,
        'text/plain',
        DOCUMENT_FAILURES.file_mismatch,
      ],
    ];
    for (const [what, type, declared, sent, sentType, message] of cases) {
      const started = await startDocument(request, user, type, declared);
      const upload = await put(started.upload.url, sent, sentType);
      expect(upload.status, `${what}: ${upload.text}`).toBe(200);

      const complete = await request.post(`/api/v1/documents/${started.id}/complete`, {
        headers: as(user),
      });
      expect(complete.status(), what).toBe(400);
      expect((await errorOf(complete)).message, what).toBe(message);
      expect(await stored('documents', user, started.id), what).toEqual([]);
      const file = await request.get(`/api/v1/documents/${started.id}/file`, { headers: as(user) });
      expect(file.status(), what).toBe(404);
    }
  });

  test('is refused by Storage when its type is not a document’s, or it is too large', async ({
    request,
    user,
  }) => {
    test.setTimeout(120_000);
    const page = bytes('<html><script>alert(1)</script></html>');
    const started = await startDocument(request, user, 'text/plain', page);
    for (const type of [
      'text/html',
      'image/svg+xml',
      'application/javascript',
      'application/octet-stream',
    ]) {
      const upload = await put(started.upload.url, page, type);
      expect(upload.status, `${type}: ${upload.text}`).toBeGreaterThanOrEqual(400);
      expect(upload.status, type).toBeLessThan(500);
    }
    // Over the bucket's 20 MB, whatever was declared.
    const huge = Buffer.alloc(20 * 1024 * 1024 + 1, 0x61);
    const upload = await put(started.upload.url, huge, 'text/plain');
    expect(upload.status, upload.text).toBeGreaterThanOrEqual(400);
    expect(upload.status).toBeLessThan(500);

    // Nothing arrived, so nothing can be finished.
    const complete = await request.post(`/api/v1/documents/${started.id}/complete`, {
      headers: as(user),
    });
    expect(complete.status()).toBe(409);
    expect(await stored('documents', user, started.id)).toEqual([]);
  });

  test('can’t be replaced once it was checked, through the same link or a new one', async ({
    request,
    user,
  }) => {
    const original = bytes(PASSAGE);
    const started = await startDocument(request, user, 'text/plain', original);
    expect((await put(started.upload.url, original, 'text/plain')).status).toBe(200);
    const passages = await request.post(`/api/v1/documents/${started.id}/chunks`, {
      headers: as(user),
      data: { chunks: [passage(PASSAGE)] },
    });
    expect(passages.status(), await passages.text()).toBe(200);
    const complete = await request.post(`/api/v1/documents/${started.id}/complete`, {
      headers: as(user),
    });
    expect(complete.status(), await complete.text()).toBe(200);

    // The same link again, asking to overwrite or not: refused, and the file is unchanged.
    const swapped = bytes(PASSAGE.replace('Six', 'Bad'));
    const overwrite: Record<string, string>[] = [{}, { 'x-upsert': 'true' }];
    for (const headers of overwrite) {
      const again = await put(started.upload.url, swapped, 'text/plain', headers);
      expect(again.status, again.text).toBeGreaterThanOrEqual(400);
      expect(again.status).toBeLessThan(500);
    }
    // Starting the same document again gives no new link: it is there already.
    const restart = await request.post('/api/v1/documents', {
      headers: as(user),
      data: {
        title: 'Hostile',
        filename: 'file.txt',
        mimeType: 'text/plain',
        sizeBytes: original.length,
        sha256: createHash('sha256').update(original).digest('hex'),
        parser: 'test 1',
        pageCount: null,
        language: 'en',
        ftsConfig: 'english',
        chunkCount: 1,
        tokenCount: 6,
      },
    });
    expect(restart.status()).toBe(200);
    expect(await restart.json()).toMatchObject({ outcome: 'exists', upload: null });

    const link = await request.get(`/api/v1/documents/${started.id}/file`, { headers: as(user) });
    expect(link.status()).toBe(200);
    const { url } = (await link.json()) as { url: string };
    const served = Buffer.from(await (await fetch(url)).arrayBuffer());
    expect(served.equals(original)).toBe(true);
  });

  test('a picture that is not the picture it says is refused, and its file deleted', async ({
    request,
    user,
  }) => {
    const png = bytes(
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13],
      'IHDR',
      [0, 0, 0x10, 0, 0, 0, 0x10, 0, 8, 2, 0, 0, 0, 0, 0, 0, 0],
    );
    const html = bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    const cases: [string, Buffer, string, string][] = [
      ['markup named as a PNG', html, 'image/png', IMAGE_PROBLEMS.unreadable],
      ['a picture of 4,096 pixels a side', png, 'image/png', IMAGE_PROBLEMS.too_many_pixels],
      ['a PNG sent as a GIF', png, 'image/gif', IMAGE_PROBLEMS.type_mismatch],
    ];
    for (const [what, body, type, message] of cases) {
      const started = await request.post('/api/v1/attachments', {
        headers: as(user),
        data: { mimeType: 'image/png', sizeBytes: body.length },
      });
      expect(started.status(), what).toBe(201);
      const { id, upload } = (await started.json()) as { id: string; upload: { url: string } };
      const sent = await put(upload.url, body, type);
      expect(sent.status, `${what}: ${sent.text}`).toBe(200);
      const complete = await request.post(`/api/v1/attachments/${id}/complete`, {
        headers: as(user),
      });
      expect(complete.status(), what).toBe(400);
      expect((await errorOf(complete)).message, what).toBe(message);
      expect(await stored('attachments', user, id), what).toEqual([]);
    }
    // SVG, which can hold a script, isn't even taken by Storage.
    const started = await request.post('/api/v1/attachments', {
      headers: as(user),
      data: { mimeType: 'image/png', sizeBytes: html.length },
    });
    const { upload } = (await started.json()) as { upload: { url: string } };
    const svg = await put(upload.url, html, 'image/svg+xml');
    expect(svg.status, svg.text).toBeGreaterThanOrEqual(400);
    expect(svg.status).toBeLessThan(500);
  });
});

test.describe('text the database can’t hold', () => {
  const HOSTILE: [string, string][] = [
    ['a zero byte', 'before\u0000after'],
    ['half of a surrogate pair', 'before\ud800after'],
    ['the other half', 'before\udc00after'],
  ];

  test('is refused or cleaned in every field a person writes, never a server error', async ({
    request,
    user,
  }) => {
    test.setTimeout(180_000);
    const conversation = await request.post('/api/v1/conversations', {
      headers: as(user),
      data: {},
    });
    const conversationId = ((await conversation.json()) as { id: string }).id;
    const project = await request.post('/api/v1/projects', {
      headers: as(user),
      data: { name: 'Plain' },
    });
    const projectId = ((await project.json()) as { id: string }).id;
    const base = await request.post('/api/v1/knowledge-bases', {
      headers: as(user),
      data: { name: 'Plain' },
    });
    const baseId = ((await base.json()) as { id: string }).id;
    const document = await startDocument(request, user, 'text/plain', bytes(PASSAGE));

    // method, route, what it is, the field named in the refusal, and a body with the text
    const fields: [string, string, string, string, (text: string) => Record<string, unknown>][] = [
      ['POST', '/api/v1/projects', 'project name', 'name', (text) => ({ name: text })],
      [
        'PATCH',
        `/api/v1/projects/${projectId}`,
        'project rename',
        'name',
        (text) => ({ name: text }),
      ],
      ['POST', '/api/v1/conversations', 'conversation title', 'title', (text) => ({ title: text })],
      [
        'PATCH',
        `/api/v1/conversations/${conversationId}`,
        'conversation rename',
        'title',
        (text) => ({ title: text }),
      ],
      [
        'POST',
        '/api/v1/knowledge-bases',
        'knowledge base name',
        'name',
        (text) => ({ name: text }),
      ],
      [
        'PATCH',
        `/api/v1/knowledge-bases/${baseId}`,
        'knowledge base rename',
        'name',
        (text) => ({ name: text }),
      ],
      [
        'PATCH',
        '/api/v1/me/profile',
        'display name',
        'displayName',
        (text) => ({ displayName: text }),
      ],
      [
        'PATCH',
        `/api/v1/documents/${document.id}`,
        'document rename',
        'title',
        (text) => ({ title: text }),
      ],
      [
        'POST',
        `/api/v1/documents/${document.id}/chunks`,
        'passage',
        'chunks.0.content',
        (text) => ({ chunks: [{ ...passage(PASSAGE), content: text }] }),
      ],
      [
        'POST',
        `/api/v1/documents/${document.id}/chunks`,
        'passage heading',
        'chunks.0.headingPath',
        (text) => ({ chunks: [{ ...passage(PASSAGE), headingPath: text }] }),
      ],
      [
        'POST',
        `/api/v1/conversations/${conversationId}/messages`,
        'message',
        'content',
        (text) => ({ content: text, parentId: null }),
      ],
    ];
    for (const [what, text] of HOSTILE) {
      for (const [method, path, field, key, body] of fields) {
        const response = await request.fetch(path, {
          method,
          headers: { ...as(user), 'content-type': 'application/json' },
          data: JSON.stringify(body(text)),
        });
        expect(response.status(), `${field}, ${what}`).toBe(400);
        expect(await errorOf(response), `${field}, ${what}`).toMatchObject({
          code: 'bad_request',
          message: `Invalid request. ${key}: ${UNSTORABLE}`,
        });
      }
    }

    // Searching reads text from the query string: a zero byte there is refused the same way.
    const search = await request.get('/api/v1/conversations/search?q=before%00after', {
      headers: as(user),
    });
    expect(search.status()).toBe(400);
    expect((await errorOf(search)).message).toBe(`Invalid request. q: ${UNSTORABLE}`);

    // Nothing was kept: no message, passage, project or knowledge base, and no name changed.
    const messages = await request.get(`/api/v1/conversations/${conversationId}/messages`, {
      headers: as(user),
    });
    expect(((await messages.json()) as { messages: unknown[] }).messages).toEqual([]);
    const projects = await request.get('/api/v1/projects', { headers: as(user) });
    expect(((await projects.json()) as { projects: { name: string }[] }).projects).toEqual([
      expect.objectContaining({ name: 'Plain' }),
    ]);
    const bases = await request.get('/api/v1/knowledge-bases', { headers: as(user) });
    expect(((await bases.json()) as { knowledgeBases: { name: string }[] }).knowledgeBases).toEqual(
      [expect.objectContaining({ name: 'Plain' })],
    );
    const passages = await request.get(`/api/v1/documents/${document.id}/chunks`, {
      headers: as(user),
    });
    expect(((await passages.json()) as { passages: unknown[] }).passages).toEqual([]);
  });

  test('takes a character outside the first plane, kept whole', async ({ request, user }) => {
    // An emoji, which JSON spells as both halves of its surrogate pair.
    const name = 'Plans \ud83d\ude80 and caf\u00e9';
    const response = await request.fetch('/api/v1/projects', {
      method: 'POST',
      headers: { ...as(user), 'content-type': 'application/json' },
      data: '{"name": "Plans \\ud83d\\ude80 and caf\\u00e9"}',
    });
    expect(response.status(), await response.text()).toBe(201);
    expect(((await response.json()) as { name: string }).name).toBe(name);
  });
});
