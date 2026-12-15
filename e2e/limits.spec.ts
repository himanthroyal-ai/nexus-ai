import { createHash, randomUUID } from 'node:crypto';
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import {
  CONVERSATION_LIMIT,
  ErrorEnvelopeSchema,
  TERMS_VERSION,
  type ErrorEnvelope,
} from '@nexus/shared';
import {
  asUser,
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  localSupabase,
  type TestUser,
} from './support/supabase';

/*
 * Abuse and quotas through the Worker, against the real local database (Phase 10, task 3):
 * each daily cap refuses once used up, without doing the work; the per-minute limits refuse
 * past their count; one person can't keep more than 5,000 conversations; and writing straight
 * to the database meets limits of its own (task 10). The caps' own arithmetic (fair shares,
 * the day's reset, the counts) is tested in the database (pgTAP) and the API's unit tests;
 * this checks the pieces are joined up.
 */

const test = base.extend<{ user: TestUser }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  user: async ({}, use) => {
    const user = await createTestUser('limits');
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

/** The Data API with the secret key, for setting up what a long day of use would leave. */
async function asServer(
  pathname: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<Response> {
  const { url, secretKey } = localSupabase();
  const response = await fetch(`${url}/rest/v1${pathname}`, {
    ...init,
    headers: { apikey: secretKey, 'content-type': 'application/json', ...init.headers },
  });
  if (!response.ok) {
    throw new Error(`${pathname}: ${String(response.status)} ${await response.text()}`);
  }
  return response;
}

async function errorOf(response: {
  json: () => Promise<unknown>;
}): Promise<ErrorEnvelope['error']> {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

async function count(user: TestUser, table: string): Promise<number> {
  const response = await asServer(`/${table}?owner_id=eq.${user.id}&select=id`, {
    headers: { prefer: 'count=exact', range: '0-0' },
  });
  return Number(response.headers.get('content-range')?.split('/')[1]);
}

/**
 * Sends `request` until it is refused with 429, at most `tries` times. A limiter's minute
 * follows the clock, so one may end during the test: the refusal then comes later, but comes.
 */
async function untilRefused(
  tries: number,
  request: () => Promise<{ status: () => number; json: () => Promise<unknown> }>,
) {
  const statuses: number[] = [];
  let refusal: ErrorEnvelope['error'] | undefined;
  while (statuses.length < tries && refusal === undefined) {
    const response = await request();
    statuses.push(response.status());
    if (response.status() === 429) refusal = await errorOf(response);
  }
  return { statuses, refusal, refusedAt: statuses.indexOf(429) };
}

async function newConversation(request: APIRequestContext, user: TestUser): Promise<string> {
  const response = await request.post('/api/v1/conversations', { headers: as(user), data: {} });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

test.describe('limits', () => {
  test('each daily cap, once used up, refuses before doing any of the work', async ({
    request,
    user,
  }) => {
    const conversation = await newConversation(request, user);
    // Today (UTC), as the caps count it: every free message, picture and passage used.
    await asServer('/user_daily_usage', {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        user_id: user.id,
        day: new Date().toISOString().slice(0, 10),
        messages: 40,
        images_uploaded: 40,
        chunks_indexed: 3000,
      }),
    });

    const message = await request.post(`/api/v1/conversations/${conversation}/messages`, {
      headers: as(user),
      data: { content: 'One more, please', parentId: null },
    });
    expect(message.status()).toBe(429);
    expect(await errorOf(message)).toMatchObject({
      code: 'quota_exhausted',
      message: 'You have used today’s free messages. They reset at midnight UTC.',
      retryable: false,
    });

    const picture = await request.post('/api/v1/attachments', {
      headers: as(user),
      data: { mimeType: 'image/png', sizeBytes: 1000 },
    });
    expect(picture.status()).toBe(429);
    expect(await errorOf(picture)).toMatchObject({
      code: 'quota_exhausted',
      message: 'You can attach up to 40 pictures a day. The count resets at midnight UTC.',
    });

    const document = await request.post('/api/v1/documents', {
      headers: as(user),
      data: {
        title: 'One more',
        filename: 'one-more.txt',
        mimeType: 'text/plain',
        sizeBytes: 20,
        sha256: createHash('sha256').update(randomUUID()).digest('hex'),
        parser: 'text 1',
        pageCount: null,
        language: 'en',
        ftsConfig: 'english',
        chunkCount: 1,
        tokenCount: 5,
      },
    });
    expect(document.status()).toBe(429);
    expect((await errorOf(document)).message).toMatch(/^You can index up to 3,000 passages a day/u);

    // Nothing was started: no message, picture or document was added.
    expect(await count(user, 'messages')).toBe(0);
    expect(await count(user, 'attachments')).toBe(0);
    expect(await count(user, 'documents')).toBe(0);
  });

  test('at most 10 new memory texts a minute, each indexed from the shared allowance', async ({
    request,
    user,
  }) => {
    const response = await asServer('/memory_items', {
      method: 'POST',
      headers: { prefer: 'return=representation' },
      body: JSON.stringify({ owner_id: user.id, kind: 'fact', content: 'Likes tea' }),
    });
    const [memory] = (await response.json()) as { id: string }[];

    let cups = 0;
    const edits = await untilRefused(21, () => {
      cups += 1;
      return request.patch(`/api/v1/memories/${memory?.id ?? ''}`, {
        headers: as(user),
        data: { content: `Likes ${String(cups)} cups of tea a day` },
      });
    });
    expect(edits.refusedAt, `statuses: ${edits.statuses.join(' ')}`).toBeGreaterThanOrEqual(10);
    expect(edits.statuses.slice(0, edits.refusedAt).every((status) => status === 200)).toBe(true);
    expect(edits.refusal).toMatchObject({
      code: 'rate_limited',
      message: 'You’re changing memories too quickly. Wait a minute, then try again.',
    });

    // Pinning indexes nothing, so it isn't counted.
    const pinned = await request.patch(`/api/v1/memories/${memory?.id ?? ''}`, {
      headers: as(user),
      data: { pinned: true },
    });
    expect(pinned.status()).toBe(200);
  });

  test('a memory that isn’t there is refused before anything is indexed', async ({
    request,
    user,
  }) => {
    // Past the per-minute count, an id of nobody's would still answer 404, not 429: it is
    // looked up first, so a made-up id can't spend the allowance or the user's own count.
    const statuses = [];
    for (let n = 0; n < 12; n += 1) {
      const response = await request.patch(`/api/v1/memories/${randomUUID()}`, {
        headers: as(user),
        data: { content: 'Likes coffee' },
      });
      statuses.push(response.status());
    }
    expect(statuses).toEqual(Array.from({ length: 12 }, () => 404));
  });

  test('at most 3 data downloads a minute', async ({ request, user }) => {
    const downloads = await untilRefused(9, () =>
      request.get('/api/v1/me/export', { headers: as(user) }),
    );
    expect(downloads.refusedAt, `statuses: ${downloads.statuses.join(' ')}`).toBeGreaterThanOrEqual(
      3,
    );
    expect(downloads.statuses.slice(0, downloads.refusedAt).every((s) => s === 200)).toBe(true);
    expect(downloads.refusal?.code).toBe('rate_limited');
  });

  test(`up to ${String(CONVERSATION_LIMIT)} conversations, then room once one is deleted`, async ({
    request,
    user,
  }) => {
    await asServer('/conversations', {
      method: 'POST',
      body: JSON.stringify(
        Array.from({ length: CONVERSATION_LIMIT }, (_, n) => ({
          owner_id: user.id,
          title: `chat ${String(n)}`,
        })),
      ),
    });

    const refused = await request.post('/api/v1/conversations', { headers: as(user), data: {} });
    expect(refused.status()).toBe(409);
    expect(await errorOf(refused)).toMatchObject({
      code: 'conflict',
      message: 'You can keep up to 5,000 conversations. Delete some to start a new one.',
    });

    const page = await request.get('/api/v1/conversations?limit=1', { headers: as(user) });
    const [oldest] = ((await page.json()) as { items: { id: string }[] }).items;
    const deleted = await request.delete(`/api/v1/conversations/${oldest?.id ?? ''}`, {
      headers: as(user),
    });
    expect(deleted.status()).toBe(204);
    await newConversation(request, user);
  });

  test('writing straight to the database, past the API, meets limits of its own', async ({
    request,
    user,
  }) => {
    const conversation = await newConversation(request, user);
    const post = (table: string, rows: unknown) =>
      asUser(user, `/${table}`, { method: 'POST', body: JSON.stringify(rows) });
    const refusal = async (response: Response) => ({
      status: response.status,
      message: ((await response.json()) as { message?: string }).message,
    });

    // 100 user messages a day, however they are written.
    const messages = (count: number, content = 'hello') =>
      Array.from({ length: count }, () => ({
        conversation_id: conversation,
        role: 'user',
        content,
      }));
    expect((await post('messages', messages(100))).status).toBe(201);
    expect(await refusal(await post('messages', messages(1)))).toEqual({
      status: 400,
      message: 'message_write_limit_reached',
    });
    expect(await count(user, 'messages')).toBe(100);

    // No longer than the API takes. (Checked by another person, whose day has room.)
    const other = await createTestUser('limits-other');
    try {
      const created = await asUser(other, '/conversations', {
        method: 'POST',
        body: JSON.stringify({ title: 'Theirs' }),
      });
      const [{ id: theirs }] = (await created.json()) as [{ id: string }];
      const long = await asUser(other, '/messages', {
        method: 'POST',
        body: JSON.stringify({
          conversation_id: theirs,
          role: 'user',
          content: 'x'.repeat(32_001),
        }),
      });
      expect(long.status).toBe(400);
    } finally {
      await deleteTestUser(other);
    }

    // 500 memories in all.
    const memories = (count: number) =>
      Array.from({ length: count }, (_, n) => ({ kind: 'fact', content: `Fact ${String(n)}` }));
    expect((await post('memory_items', memories(500))).status).toBe(201);
    expect(await refusal(await post('memory_items', memories(1)))).toEqual({
      status: 400,
      message: 'memory_limit_reached',
    });
    expect(await count(user, 'memory_items')).toBe(500);
  });
});
