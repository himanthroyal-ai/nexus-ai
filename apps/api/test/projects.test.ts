import { ErrorEnvelopeSchema, ProjectListSchema, ProjectSchema } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { PROJECT_LIMIT_REACHED, PROJECT_NOT_FOUND } from '../src/routes/projects';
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

const ID = '00000000-0000-4000-8000-0000000000a1';
const TABLE = `${PROJECT_URL}/rest/v1/projects`;
const ZWSP = String.fromCodePoint(0x200b);
const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const BELL = String.fromCodePoint(7);

function call(path: string, init: { method?: string; body?: unknown } = {}) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `https://nexus.example/api/v1/projects${path}`,
    {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    },
    env,
  );
}

const row = (fields: Record<string, unknown> = {}) => ({
  id: ID,
  name: 'Garden',
  created_at: '2026-12-15T08:00:00+00:00',
  updated_at: '2026-12-15T09:00:00.5+00:00',
  conversations: [{ count: 3 }],
  ...fields,
});

const refusal = (message: string, code: string) =>
  json({ code, message, details: null, hint: null }, { status: 400 });

const bodyOf = (request: RecordedRequest | undefined): unknown =>
  JSON.parse(request?.body ?? 'null') as unknown;

async function errorOf(response: Response) {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

function expectAsUser(request: RecordedRequest | undefined) {
  expect(request?.headers.get('authorization')).toBe(`Bearer ${token}`);
  expect(request?.headers.get('apikey')).toBe('sb_publishable_test');
}

describe('GET /api/v1/projects', () => {
  it('lists the projects by name as the user, with how many chats each holds', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json([row(), row({ id: ID.replace('a1', 'a2'), name: 'Taxes', conversations: [] })])
        : unexpected(request),
    );

    const response = await call('');

    expect(response.status).toBe(200);
    expect(ProjectListSchema.parse(await response.json())).toEqual({
      projects: [
        {
          id: ID,
          name: 'Garden',
          chatCount: 3,
          createdAt: '2026-12-15T08:00:00.000Z',
          updatedAt: '2026-12-15T09:00:00.500Z',
        },
        {
          id: ID.replace('a1', 'a2'),
          name: 'Taxes',
          chatCount: 0,
          createdAt: '2026-12-15T08:00:00.000Z',
          updatedAt: '2026-12-15T09:00:00.500Z',
        },
      ],
      limit: 50,
    });
    const [query] = requests;
    expectAsUser(query);
    expect(query?.url.searchParams.get('select')).toBe(
      'id,name,created_at,updated_at,conversations(count)',
    );
    expect(query?.url.searchParams.get('order')).toBe('name.asc,id.asc');
    expect(query?.url.searchParams.get('limit')).toBe('50');
  });
});

describe('POST /api/v1/projects', () => {
  it('makes a project as the user, cleaning its name', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json(row({ conversations: [{ count: 0 }] }), { status: 201 })
        : unexpected(request),
    );

    const response = await call('', {
      method: 'POST',
      body: { name: ` Gar${ZWSP}den${LINE_SEPARATOR} ` },
    });

    expect(response.status).toBe(201);
    expect(ProjectSchema.parse(await response.json())).toMatchObject({ id: ID, chatCount: 0 });
    const [insert] = requests;
    expectAsUser(insert);
    expect(insert?.method).toBe('POST');
    expect(bodyOf(insert)).toEqual({ name: 'Garden' });
    expect(insert?.url.searchParams.get('select')).toBe(
      'id,name,created_at,updated_at,conversations(count)',
    );
  });

  it('refuses a 51st project', async () => {
    interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? refusal('project_limit_reached', 'P0001')
        : unexpected(request),
    );

    const response = await call('', { method: 'POST', body: { name: 'One more' } });

    expect(response.status).toBe(409);
    expect((await errorOf(response)).message).toBe(PROJECT_LIMIT_REACHED);
    expect(PROJECT_LIMIT_REACHED).toBe(
      'You can make up to 50 projects. Delete one to make another.',
    );
  });

  it.each([
    ['nothing but hidden characters', ZWSP],
    ['nothing but spaces', '   '],
    ['a control character', `Gar${BELL}den`],
    ['too long a name', 'x'.repeat(121)],
  ])('refuses %s, without asking the database', async (_, name) => {
    const requests = interceptFetch(unexpected);
    const response = await call('', { method: 'POST', body: { name } });
    expect(response.status).toBe(400);
    expect(requests).toEqual([]);
  });

  it('refuses anything but a name', async () => {
    const requests = interceptFetch(unexpected);
    const response = await call('', {
      method: 'POST',
      body: { name: 'Garden', owner_id: '00000000-0000-4000-8000-000000000099' },
    });
    expect(response.status).toBe(400);
    expect(requests).toEqual([]);
  });
});

describe('PATCH /api/v1/projects/{id}', () => {
  it('renames a project as the user', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([row({ name: 'Allotment' })]) : unexpected(request),
    );

    const response = await call(`/${ID}`, { method: 'PATCH', body: { name: ' Allotment ' } });

    expect(response.status).toBe(200);
    expect(ProjectSchema.parse(await response.json())).toMatchObject({
      name: 'Allotment',
      chatCount: 3,
    });
    const [update] = requests;
    expectAsUser(update);
    expect(update?.method).toBe('PATCH');
    expect(update?.url.searchParams.get('id')).toBe(`eq.${ID}`);
    expect(bodyOf(update)).toEqual({ name: 'Allotment' });
  });

  it('refuses an empty change, and reports a project it can’t see', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([]) : unexpected(request),
    );

    expect((await call(`/${ID}`, { method: 'PATCH', body: {} })).status).toBe(400);
    expect(requests).toEqual([]);

    const missing = await call(`/${ID}`, { method: 'PATCH', body: { name: 'Elsewhere' } });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).message).toBe(PROJECT_NOT_FOUND);
  });

  it('refuses an id that isn’t one', async () => {
    const requests = interceptFetch(unexpected);
    const response = await call('/garden', { method: 'PATCH', body: { name: 'x' } });
    expect(response.status).toBe(400);
    expect(requests).toEqual([]);
  });
});

describe('DELETE /api/v1/projects/{id}', () => {
  it('deletes a project as the user, and reports one it can’t see', async () => {
    let deleted: unknown[] = [{ id: ID }];
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json(deleted) : unexpected(request),
    );

    expect((await call(`/${ID}`, { method: 'DELETE' })).status).toBe(204);
    expectAsUser(requests[0]);
    expect(requests[0]?.method).toBe('DELETE');
    expect(requests[0]?.url.searchParams.get('id')).toBe(`eq.${ID}`);

    deleted = [];
    const missing = await call(`/${ID}`, { method: 'DELETE' });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).message).toBe(PROJECT_NOT_FOUND);
  });
});

describe('/api/v1/projects without a sign-in', () => {
  it('answers 401 and asks nothing of the database', async () => {
    const requests = interceptFetch(unexpected);
    const response = await createApp({ auth: { keySet: () => keys.keySet } }).request(
      'https://nexus.example/api/v1/projects',
      {},
      env,
    );
    expect(response.status).toBe(401);
    expect(requests).toEqual([]);
  });
});
