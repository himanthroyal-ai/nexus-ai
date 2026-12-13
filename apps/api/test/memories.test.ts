import { MEMORY_REFUSED } from '@nexus/core';
import {
  ErrorEnvelopeSchema,
  ForgottenSchema,
  MemoryItemSchema,
  MemoryListSchema,
} from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { OFFLINE_EMBEDDING_ID } from '../src/providers/embeddings';
import { MEMORY_EDIT_UNAVAILABLE } from '../src/routes/memories';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  USER_ID,
  type RecordedRequest,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const MEMORY_ID = '00000000-0000-4000-8000-0000000000e1';
const TABLE = `${PROJECT_URL}/rest/v1/memory_items`;
const FORGET = `${PROJECT_URL}/rest/v1/rpc/forget_memories`;

/** With the offline chat models (development, tests), memories are indexed offline. */
const OFFLINE: Partial<Cloudflare.Env> = { CHAT_MODEL: 'scripted', ENVIRONMENT: 'test' };

function call(
  path: string,
  init: { method?: string; body?: unknown; bindings?: Partial<Cloudflare.Env> } = {},
) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `https://nexus.example/api/v1/memories${path}`,
    {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    },
    init.bindings ? { ...env, ...init.bindings } : env,
  );
}

const row = (fields: Record<string, unknown> = {}) => ({
  id: MEMORY_ID,
  kind: 'preference',
  content: 'Prefers metric units',
  pinned: false,
  created_at: '2026-12-10T08:00:00.123456+00:00',
  last_accessed_at: null,
  access_count: 0,
  expires_at: null,
  ...fields,
});

const bodyOf = (request: RecordedRequest | undefined): Record<string, unknown> =>
  JSON.parse(request?.body ?? 'null') as Record<string, unknown>;

describe('GET /api/v1/memories', () => {
  it('lists the live memories as the user, pinned first, then the newest', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json([
            row({ pinned: true }),
            row({
              id: '00000000-0000-4000-8000-0000000000e2',
              kind: 'episodic',
              content: 'Is moving to Berlin in March 2027',
              last_accessed_at: '2026-12-11T09:30:00+00:00',
              access_count: 3,
              expires_at: '2027-03-10T08:00:00+00:00',
            }),
          ])
        : unexpected(request),
    );

    const response = await call('');

    expect(response.status).toBe(200);
    const list = MemoryListSchema.parse(await response.json());
    expect(list.limit).toBe(500);
    expect(list.memories).toEqual([
      {
        id: MEMORY_ID,
        kind: 'preference',
        content: 'Prefers metric units',
        pinned: true,
        createdAt: '2026-12-10T08:00:00.123Z',
        lastUsedAt: null,
        uses: 0,
        expiresAt: null,
      },
      expect.objectContaining({
        kind: 'episodic',
        lastUsedAt: '2026-12-11T09:30:00.000Z',
        uses: 3,
        expiresAt: '2027-03-10T08:00:00.000Z',
      }),
    ]);

    const [query] = requests;
    expect(query?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(query?.url.searchParams.get('superseded_by')).toBe('is.null');
    expect(query?.url.searchParams.get('or')).toMatch(/^\(expires_at\.is\.null,expires_at\.gt\./);
    expect(query?.url.searchParams.get('order')).toBe('pinned.desc,created_at.desc,id.asc');
    expect(query?.url.searchParams.get('limit')).toBe('500');
  });
});

describe('PATCH /api/v1/memories/{id}', () => {
  it('pins a memory as the user, without indexing it again', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([row({ pinned: true })]) : unexpected(request),
    );

    const response = await call(`/${MEMORY_ID}`, { method: 'PATCH', body: { pinned: true } });

    expect(response.status).toBe(200);
    expect(MemoryItemSchema.parse(await response.json()).pinned).toBe(true);
    const [update] = requests;
    expect(update?.method).toBe('PATCH');
    expect(update?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(update?.url.searchParams.get('id')).toBe(`eq.${MEMORY_ID}`);
    expect(update?.url.searchParams.get('superseded_by')).toBe('is.null');
    expect(bodyOf(update)).toEqual({ pinned: true });
  });

  it('checks and indexes a new text, so answers find it by its meaning', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json([row({ content: 'Prefers green tea' })])
        : unexpected(request),
    );

    const response = await call(`/${MEMORY_ID}`, {
      method: 'PATCH',
      body: { content: '  Prefers green tea  ', kind: 'preference' },
      bindings: OFFLINE,
    });

    expect(response.status).toBe(200);
    const update = bodyOf(requests[0]);
    expect(update).toMatchObject({
      content: 'Prefers green tea',
      kind: 'preference',
      embedding_model: OFFLINE_EMBEDDING_ID,
    });
    expect(String(update.embedding)).toMatch(/^\[-?[\d.]+(,-?[\d.]+){511}\]$/);
  });

  it.each([
    ['My bank password is hunter2', MEMORY_REFUSED.secret],
    ['Card 4111 1111 1111 1111', MEMORY_REFUSED.payment],
    ['Email me at asha@example.com', MEMORY_REFUSED.contact],
  ])('refuses "%s" before saving anything', async (content, message) => {
    const requests = interceptFetch(unexpected);

    const response = await call(`/${MEMORY_ID}`, {
      method: 'PATCH',
      body: { content },
      bindings: OFFLINE,
    });

    expect(response.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(message);
    expect(requests).toEqual([]);
  });

  it('says when a new text cannot be indexed, and changes nothing', async () => {
    const requests = interceptFetch(unexpected);

    const response = await call(`/${MEMORY_ID}`, {
      method: 'PATCH',
      body: { content: 'Prefers green tea' },
    });

    expect(response.status).toBe(503);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(
      MEMORY_EDIT_UNAVAILABLE,
    );
    expect(requests).toEqual([]);
  });

  it('reports a memory that is not the caller’s, or replaced, as not found', async () => {
    interceptFetch(() => json([]));
    const response = await call(`/${MEMORY_ID}`, { method: 'PATCH', body: { pinned: false } });
    expect(response.status).toBe(404);
  });

  it('refuses an empty change', async () => {
    const requests = interceptFetch(unexpected);
    const response = await call(`/${MEMORY_ID}`, { method: 'PATCH', body: {} });
    expect(response.status).toBe(400);
    expect(requests).toEqual([]);
  });
});

describe('DELETE /api/v1/memories', () => {
  it('forgets one memory through the server, for the verified user only', async () => {
    const requests = interceptFetch((request) =>
      request.url.href === FORGET ? json(1) : unexpected(request),
    );

    const response = await call(`/${MEMORY_ID}`, { method: 'DELETE' });

    expect(response.status).toBe(204);
    expect(requests[0]?.headers.get('apikey')).toBe('sb_secret_test');
    expect(requests[0]?.headers.get('authorization')).toBeNull();
    expect(bodyOf(requests[0])).toEqual({ p_owner_id: USER_ID, p_memory_id: MEMORY_ID });
  });

  it('reports a memory that was not there as not found', async () => {
    interceptFetch((request) => (request.url.href === FORGET ? json(0) : unexpected(request)));
    const response = await call(`/${MEMORY_ID}`, { method: 'DELETE' });
    expect(response.status).toBe(404);
  });

  it('forgets everything, and says how many', async () => {
    const requests = interceptFetch((request) =>
      request.url.href === FORGET ? json(7) : unexpected(request),
    );

    const response = await call('', { method: 'DELETE' });

    expect(response.status).toBe(200);
    expect(ForgottenSchema.parse(await response.json())).toEqual({ forgotten: 7 });
    expect(bodyOf(requests[0])).toEqual({ p_owner_id: USER_ID });
  });
});
