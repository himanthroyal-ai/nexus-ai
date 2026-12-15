import { ErrorEnvelopeSchema, KnowledgeBaseListSchema, KnowledgeBaseSchema } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import {
  KNOWLEDGE_BASE_LIMIT_REACHED,
  KNOWLEDGE_BASE_NOT_FOUND,
  MEMBER_NOT_FOUND,
} from '../src/routes/knowledge-bases';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  type RecordedRequest,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const KB_ID = '00000000-0000-4000-8000-0000000000b1';
const DOC_ID = '00000000-0000-4000-8000-0000000000d1';
const OTHER_DOC_ID = '00000000-0000-4000-8000-0000000000d2';
const TABLE = `${PROJECT_URL}/rest/v1/knowledge_bases`;
const MEMBERS = `${PROJECT_URL}/rest/v1/knowledge_base_documents`;
const ZWSP = String.fromCodePoint(0x200b);
const LINE_SEPARATOR = String.fromCodePoint(0x2028);

function call(path: string, init: { method?: string; body?: unknown } = {}) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `https://nexus.example/api/v1/knowledge-bases${path}`,
    {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    },
    env,
  );
}

const row = (fields: Record<string, unknown> = {}) => ({
  id: KB_ID,
  name: 'Research',
  description: null,
  created_at: '2026-12-12T08:00:00+00:00',
  updated_at: '2026-12-12T09:00:00.5+00:00',
  knowledge_base_documents: [{ document_id: DOC_ID }, { document_id: OTHER_DOC_ID }],
  ...fields,
});

const refusal = (message: string, code: string) =>
  json({ code, message, details: null, hint: null }, { status: code === '23503' ? 409 : 400 });

const bodyOf = (request: RecordedRequest | undefined): unknown =>
  JSON.parse(request?.body ?? 'null') as unknown;

async function errorOf(response: Response) {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

function expectAsUser(request: RecordedRequest | undefined) {
  expect(request?.headers.get('authorization')).toBe(`Bearer ${token}`);
  expect(request?.headers.get('apikey')).toBe('sb_publishable_test');
}

describe('GET /api/v1/knowledge-bases', () => {
  it('lists the knowledge bases as the user, with their documents', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([row()]) : unexpected(request),
    );

    const response = await call('');

    expect(response.status).toBe(200);
    expect(KnowledgeBaseListSchema.parse(await response.json())).toEqual({
      knowledgeBases: [
        {
          id: KB_ID,
          name: 'Research',
          description: null,
          documentIds: [DOC_ID, OTHER_DOC_ID],
          createdAt: '2026-12-12T08:00:00.000Z',
          updatedAt: '2026-12-12T09:00:00.500Z',
        },
      ],
      limit: 50,
    });
    const [query] = requests;
    expectAsUser(query);
    expect(query?.url.searchParams.get('select')).toBe(
      'id,name,description,created_at,updated_at,knowledge_base_documents(document_id)',
    );
    expect(query?.url.searchParams.get('order')).toBe('updated_at.desc,id.asc');
    expect(query?.url.searchParams.get('knowledge_base_documents.order')).toBe(
      'added_at.asc,document_id.asc',
    );
    expect(query?.url.searchParams.get('limit')).toBe('50');
  });
});

describe('POST /api/v1/knowledge-bases', () => {
  it('makes a knowledge base as the user, cleaning its name', async () => {
    // .single() asks PostgREST for one object, not a list.
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json(row({ knowledge_base_documents: [] }), { status: 201 })
        : unexpected(request),
    );

    const response = await call('', {
      method: 'POST',
      body: { name: ` Deep${ZWSP}${LINE_SEPARATOR}research `, description: '   ' },
    });

    expect(response.status).toBe(201);
    expect(KnowledgeBaseSchema.parse(await response.json()).documentIds).toEqual([]);
    const [insert] = requests;
    expectAsUser(insert);
    expect(insert?.method).toBe('POST');
    expect(bodyOf(insert)).toEqual({ name: 'Deep research', description: null });
  });

  it('refuses a 51st knowledge base', async () => {
    interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? refusal('knowledge_base_limit_reached', 'P0001')
        : unexpected(request),
    );

    const response = await call('', { method: 'POST', body: { name: 'One more' } });

    expect(response.status).toBe(409);
    expect((await errorOf(response)).message).toBe(KNOWLEDGE_BASE_LIMIT_REACHED);
  });

  it('refuses a name of nothing but hidden characters', async () => {
    const requests = interceptFetch(unexpected);
    const response = await call('', { method: 'POST', body: { name: ZWSP } });
    expect(response.status).toBe(400);
    expect(requests).toEqual([]);
  });
});

describe('PATCH /api/v1/knowledge-bases/{id}', () => {
  it('changes only what was sent', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json([row({ description: 'Papers for the review' })])
        : unexpected(request),
    );

    const response = await call(`/${KB_ID}`, {
      method: 'PATCH',
      body: { description: ' Papers for the review ' },
    });

    expect(response.status).toBe(200);
    expect(KnowledgeBaseSchema.parse(await response.json()).description).toBe(
      'Papers for the review',
    );
    const [update] = requests;
    expectAsUser(update);
    expect(update?.url.searchParams.get('id')).toBe(`eq.${KB_ID}`);
    expect(bodyOf(update)).toEqual({ description: 'Papers for the review' });
  });

  it('refuses an empty change, and reports a knowledge base it can’t see', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([]) : unexpected(request),
    );

    expect((await call(`/${KB_ID}`, { method: 'PATCH', body: {} })).status).toBe(400);
    expect(requests).toEqual([]);

    const missing = await call(`/${KB_ID}`, { method: 'PATCH', body: { name: 'Elsewhere' } });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).message).toBe(KNOWLEDGE_BASE_NOT_FOUND);
  });
});

describe('DELETE /api/v1/knowledge-bases/{id}', () => {
  it('deletes a knowledge base as the user, and reports one it can’t see', async () => {
    let deleted: unknown[] = [{ id: KB_ID }];
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json(deleted) : unexpected(request),
    );

    expect((await call(`/${KB_ID}`, { method: 'DELETE' })).status).toBe(204);
    expectAsUser(requests[0]);
    expect(requests[0]?.method).toBe('DELETE');
    expect(requests[0]?.url.searchParams.get('id')).toBe(`eq.${KB_ID}`);

    deleted = [];
    expect((await call(`/${KB_ID}`, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('/api/v1/knowledge-bases/{id}/documents/{documentId}', () => {
  const MEMBER = `/${KB_ID}/documents/${DOC_ID}`;

  it('puts a document in as the user, and again changes nothing', async () => {
    let answer = () => new Response(null, { status: 201 });
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(MEMBERS) ? answer() : unexpected(request),
    );

    expect((await call(MEMBER, { method: 'PUT' })).status).toBe(204);
    expectAsUser(requests[0]);
    expect(bodyOf(requests[0])).toEqual({ knowledge_base_id: KB_ID, document_id: DOC_ID });

    answer = () =>
      requests.at(-1)?.method === 'GET'
        ? json([{ document_id: DOC_ID }])
        : refusal('duplicate key value violates unique constraint', '23505');
    expect((await call(MEMBER, { method: 'PUT' })).status).toBe(204);
    // The link was looked up, as the user, to see it is theirs.
    expect(requests.at(-1)?.method).toBe('GET');
    expectAsUser(requests.at(-1));
    expect(requests.at(-1)?.url.searchParams.get('knowledge_base_id')).toBe(`eq.${KB_ID}`);
    expect(requests.at(-1)?.url.searchParams.get('document_id')).toBe(`eq.${DOC_ID}`);
  });

  it('reports someone else’s existing link as not found, not as already there', async () => {
    // Their link has the same pair, so the insert collides before the owner is checked.
    interceptFetch((request) => {
      if (!request.url.href.startsWith(MEMBERS)) return unexpected(request);
      return request.method === 'GET'
        ? json([])
        : refusal('duplicate key value violates unique constraint', '23505');
    });

    const response = await call(MEMBER, { method: 'PUT' });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).message).toBe(MEMBER_NOT_FOUND);
  });

  it('reports someone else’s knowledge base or document as not found', async () => {
    interceptFetch((request) =>
      request.url.href.startsWith(MEMBERS)
        ? refusal('insert or update violates foreign key constraint', '23503')
        : unexpected(request),
    );

    const response = await call(MEMBER, { method: 'PUT' });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).message).toBe(MEMBER_NOT_FOUND);
  });

  it('takes a document out as the user, and reports one that wasn’t in', async () => {
    let removed: unknown[] = [{ document_id: DOC_ID }];
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(MEMBERS) ? json(removed) : unexpected(request),
    );

    expect((await call(MEMBER, { method: 'DELETE' })).status).toBe(204);
    expectAsUser(requests[0]);
    expect(requests[0]?.url.searchParams.get('knowledge_base_id')).toBe(`eq.${KB_ID}`);
    expect(requests[0]?.url.searchParams.get('document_id')).toBe(`eq.${DOC_ID}`);

    removed = [];
    expect((await call(MEMBER, { method: 'DELETE' })).status).toBe(404);
  });
});
