import {
  ConversationPageSchema,
  ConversationSearchSchema,
  ErrorEnvelopeSchema,
} from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { CONVERSATION_LIMIT_REACHED } from '../src/routes/conversations';
import {
  createTestKeys,
  interceptFetch,
  json,
  signToken,
  unexpected,
  USER_ID,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const BASE = 'https://nexus.example/api/v1/conversations';

function call(
  path: string,
  init: { method?: string; body?: string; headers?: Record<string, string> } = {},
) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `${BASE}${path}`,
    {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...init.headers,
      },
    },
    env,
  );
}

function row(index: number, pinned = false) {
  const id = `00000000-0000-4000-8000-${String(1000 - index).padStart(12, '0')}`;
  return {
    id,
    title: `Chat ${String(index)}`,
    pinned,
    archived_at: null,
    project_id: null,
    model_preference: null,
    created_at: '2026-12-01T00:00:00+00:00',
    // Microsecond precision, as Postgres returns it.
    updated_at: `2026-12-11T10:${String(59 - index).padStart(2, '0')}:00.123456+00:00`,
  };
}

describe('GET /api/v1/conversations', () => {
  it('asks for one page plus one row, in sidebar order, for the caller only', async () => {
    const rows = Array.from({ length: 4 }, (_, index) => row(index, index === 0));
    const requests = interceptFetch(() => json(rows));

    const response = await call('?limit=3');

    expect(response.status).toBe(200);
    const page = ConversationPageSchema.parse(await response.json());
    expect(page.items.map((item) => item.title)).toEqual(['Chat 0', 'Chat 1', 'Chat 2']);
    expect(page.items[0]?.updatedAt).toBe('2026-12-11T10:59:00.123Z');
    expect(page.nextCursor).not.toBeNull();

    const query = requests[0]?.url.searchParams;
    expect(query?.get('owner_id')).toBe(`eq.${USER_ID}`);
    expect(query?.get('archived_at')).toBe('is.null');
    expect(query?.get('order')).toBe('pinned.desc,updated_at.desc,id.desc');
    expect(query?.get('limit')).toBe('4');
    expect(query?.has('or')).toBe(false);
  });

  it('continues after the cursor with the exact microsecond timestamp', async () => {
    const rows = [row(0, true), row(1), row(2)];
    interceptFetch(() => json(rows));
    const first = ConversationPageSchema.parse(await (await call('?limit=1')).json());
    expect(first.nextCursor).not.toBeNull();

    const requests = interceptFetch(() => json([]));
    const second = await call(`?limit=1&cursor=${first.nextCursor ?? ''}`);

    expect(second.status).toBe(200);
    expect(ConversationPageSchema.parse(await second.json()).nextCursor).toBeNull();
    // After a pinned row: every unpinned row, then pinned rows that sort after it.
    const pinned = rows[0];
    expect(requests[0]?.url.searchParams.get('or')).toBe(
      `(pinned.eq.false,and(pinned.eq.true,updated_at.lt."${pinned?.updated_at ?? ''}"),` +
        `and(pinned.eq.true,updated_at.eq."${pinned?.updated_at ?? ''}",id.lt.${pinned?.id ?? ''}))`,
    );
  });

  it('lists archived conversations on request', async () => {
    const requests = interceptFetch(() => json([]));
    await call('?archived=true');
    expect(requests[0]?.url.searchParams.get('archived_at')).toBe('not.is.null');
  });

  it("lists one project's chats, or with personal those in no project", async () => {
    const project = '00000000-0000-4000-8000-0000000000a1';
    const requests = interceptFetch(() => json([]));

    expect((await call(`?project=${project}`)).status).toBe(200);
    expect((await call('?project=personal')).status).toBe(200);
    expect((await call('')).status).toBe(200);

    expect(requests.map((request) => request.url.searchParams.get('project_id'))).toEqual([
      `eq.${project}`,
      'is.null',
      null,
    ]);
    // Still only the caller's, and not archived.
    expect(requests[0]?.url.searchParams.get('owner_id')).toBe(`eq.${USER_ID}`);
    expect(requests[1]?.url.searchParams.get('archived_at')).toBe('is.null');
  });

  it('refuses a project that is neither an id nor personal', async () => {
    const requests = interceptFetch(() => json([]));
    expect((await call('?project=Personal')).status).toBe(400);
    expect((await call('?project=x),or(owner_id.neq.0')).status).toBe(400);
    expect(requests).toEqual([]);
  });

  for (const cursor of ['not-base64!', btoa('[true,"yesterday","x"]'), btoa('{"or":"1=1"}')]) {
    it(`refuses a tampered cursor (${cursor.slice(0, 12)}…) before querying`, async () => {
      const requests = interceptFetch(unexpected);
      const response = await call(`?cursor=${encodeURIComponent(cursor)}`);
      expect(response.status).toBe(400);
      expect(requests).toHaveLength(0);
    });
  }

  it('refuses an out-of-range page size', async () => {
    interceptFetch(unexpected);
    expect((await call('?limit=0')).status).toBe(400);
    expect((await call('?limit=101')).status).toBe(400);
  });

  it('takes 100 a page and a cursor of 400 characters, and no more (Phase 10)', async () => {
    const requests = interceptFetch(() => json([]));
    expect((await call('?limit=100')).status).toBe(200);
    expect(requests[0]?.url.searchParams.get('limit')).toBe('101');

    // A cursor padded with spaces, which JSON allows: 300 bytes are 400 characters of base64.
    const last = row(0);
    const padded = (bytes: number) => {
      const json = `[false,"${last.updated_at}","${last.id}"]`;
      const text = json.replace(',', ','.padEnd(bytes - json.length + 1, ' '));
      return btoa(text).replace(/=+$/, '');
    };
    expect(padded(300)).toHaveLength(400);
    expect((await call(`?cursor=${padded(300)}`)).status).toBe(200);
    expect(requests).toHaveLength(2);
    expect((await call(`?cursor=${padded(301)}`)).status).toBe(400);
    expect(requests).toHaveLength(2);
  });
});

describe('GET /api/v1/conversations/search', () => {
  it('searches as the caller and returns each match with its snippet', async () => {
    const requests = interceptFetch(() =>
      json([
        { ...row(1), snippet: 'a weekend in \uE000Lisbon\uE001 on a budget' },
        { ...row(2), snippet: null },
      ]),
    );

    const response = await call('/search?q=%20Lisbon%20trip%20&limit=5');

    expect(response.status).toBe(200);
    const result = ConversationSearchSchema.parse(await response.json());
    expect(result.items.map((item) => [item.conversation.title, item.snippet])).toEqual([
      ['Chat 1', 'a weekend in \uE000Lisbon\uE001 on a budget'],
      ['Chat 2', null],
    ]);
    expect(result.items[0]?.conversation.updatedAt).toBe('2026-12-11T10:58:00.123Z');

    const request = requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url.pathname).toBe('/rest/v1/rpc/search_conversations');
    // The user's own token: row-level security keeps the search to their conversations.
    expect(request?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(JSON.parse(request?.body ?? '')).toEqual({ p_query: 'Lisbon trip', p_limit: 5 });
  });

  it('asks for 20 matches by default', async () => {
    const requests = interceptFetch(() => json([]));
    const response = await call('/search?q=lisbon');
    expect(ConversationSearchSchema.parse(await response.json()).items).toEqual([]);
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({ p_query: 'lisbon', p_limit: 20 });
  });

  for (const query of ['', '?q=', '?q=%20%20', `?q=${'a'.repeat(201)}`, '?q=x&limit=51']) {
    it(`refuses "${query.slice(0, 16)}" before searching`, async () => {
      const requests = interceptFetch(unexpected);
      const response = await call(`/search${query}`);
      expect(response.status).toBe(400);
      expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('bad_request');
      expect(requests).toHaveLength(0);
    });
  }
});

describe('conversation by id', () => {
  it('refuses an id that is not a UUID before querying', async () => {
    const requests = interceptFetch(unexpected);
    expect((await call('/not-a-uuid')).status).toBe(400);
    expect((await call('/1', { method: 'DELETE' })).status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it('reports 404 when a delete matched nothing (missing, or not the caller’s)', async () => {
    interceptFetch(() => new Response(null, { status: 204, headers: { 'content-range': '*/0' } }));
    const response = await call('/22222222-2222-4222-8222-222222222222', { method: 'DELETE' });
    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('not_found');
  });

  it('answers 204 when a delete removed the conversation', async () => {
    interceptFetch(() => new Response(null, { status: 204, headers: { 'content-range': '*/1' } }));
    const response = await call('/22222222-2222-4222-8222-222222222222', { method: 'DELETE' });
    expect(response.status).toBe(204);
  });

  it('rejects unknown fields instead of ignoring them', async () => {
    const requests = interceptFetch(unexpected);
    const response = await call('/22222222-2222-4222-8222-222222222222', {
      method: 'PATCH',
      body: JSON.stringify({ title: 'x', owner_id: USER_ID }),
    });
    expect(response.status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it('reports a project the caller does not own as not found', async () => {
    interceptFetch(() =>
      json(
        { code: '23503', message: 'insert or update violates foreign key constraint', details: '' },
        { status: 409 },
      ),
    );
    const response = await call('', {
      method: 'POST',
      body: JSON.stringify({ projectId: '33333333-3333-4333-8333-333333333333' }),
    });
    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(
      'The project does not exist.',
    );
  });

  it('says so when the caller already keeps the most conversations', async () => {
    interceptFetch(() =>
      json(
        { code: 'P0001', message: 'conversation_limit_reached', details: null },
        { status: 400 },
      ),
    );
    const response = await call('', { method: 'POST', body: JSON.stringify({}) });
    expect(response.status).toBe(409);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error).toMatchObject({
      code: 'conflict',
      message: CONVERSATION_LIMIT_REACHED,
    });
    expect(CONVERSATION_LIMIT_REACHED).toBe(
      'You can keep up to 5,000 conversations. Delete some to start a new one.',
    );
  });
});
