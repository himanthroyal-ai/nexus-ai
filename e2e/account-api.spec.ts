import { test as base, expect, type APIRequestContext } from '@playwright/test';
import {
  ConversationPageSchema,
  ConversationSchema,
  DailyUsageSchema,
  ErrorEnvelopeSchema,
  MeResponseSchema,
  ModelListSchema,
  PreferencesSchema,
  TERMS_VERSION,
} from '@nexus/shared';
import {
  asUser,
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from './support/supabase';

/**
 * The Worker against the real local database (Phase 2 exit criteria). Each test gets two
 * fresh users, so tests stay independent and can run in parallel.
 */
const test = base.extend<{ alice: TestUser; bob: TestUser }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  alice: async ({}, use) => {
    const user = await createTestUser('alice');
    await use(user);
    await deleteTestUser(user);
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  bob: async ({}, use) => {
    const user = await createTestUser('bob');
    await use(user);
    await deleteTestUser(user);
  },
});

const ONBOARDING = {
  // Cloudflare's test secret (set by `pnpm dev:env`) passes any token outside production.
  turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
  confirmAdult: true,
  termsVersion: TERMS_VERSION,
  allowTrainingProviders: false,
  timezone: 'Asia/Kolkata',
};

function as(user: TestUser) {
  return { authorization: user.bearer };
}

async function createConversation(request: APIRequestContext, user: TestUser, title: string) {
  const response = await request.post('/api/v1/conversations', {
    headers: as(user),
    data: { title },
  });
  expect(response.status()).toBe(201);
  return ConversationSchema.parse(await response.json());
}

test.describe('account', () => {
  test('a new user starts with private defaults and must finish onboarding', async ({
    request,
    alice,
  }) => {
    const response = await request.get('/api/v1/me', { headers: as(alice) });
    expect(response.status()).toBe(200);
    const me = MeResponseSchema.parse(await response.json());
    expect(me.profile).toMatchObject({ id: alice.id, displayName: 'Test alice' });
    expect(me.onboarded).toBe(false);
    expect(me.isAdmin).toBe(false);
    expect(me.preferences.allowTrainingProviders).toBe(false);
  });

  test('onboarding records consent, the memory choice, 18+ and the terms', async ({
    request,
    alice,
  }) => {
    const response = await request.post('/api/v1/me/onboarding', {
      headers: as(alice),
      data: { ...ONBOARDING, allowTrainingProviders: true, memoryEnabled: false },
    });
    expect(response.status()).toBe(200);
    expect(MeResponseSchema.parse(await response.json())).toMatchObject({
      onboarded: true,
      profile: { timezone: 'Asia/Kolkata' },
      preferences: { allowTrainingProviders: true, memoryEnabled: false },
    });

    const me = MeResponseSchema.parse(
      await (await request.get('/api/v1/me', { headers: as(alice) })).json(),
    );
    expect(me.onboarded).toBe(true);
  });

  test('users cannot mark themselves onboarded through the Data API', async ({ alice }) => {
    const direct = await asUser(alice, `/profiles?id=eq.${alice.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ age_confirmed_at: new Date().toISOString() }),
    });
    expect(direct.status).toBe(403);
    const rpc = await asUser(alice, '/rpc/complete_onboarding', {
      method: 'POST',
      body: JSON.stringify({ p_owner_id: alice.id, p_terms_version: TERMS_VERSION }),
    });
    expect(rpc.ok).toBe(false);
  });

  test('preferences change, within their allowed values', async ({ request, alice }) => {
    const changed = await request.patch('/api/v1/me/preferences', {
      headers: as(alice),
      data: { responseStyle: 'concise', theme: 'dark', customInstructions: 'Be brief.' },
    });
    expect(changed.status()).toBe(200);
    expect(PreferencesSchema.parse(await changed.json())).toMatchObject({
      responseStyle: 'concise',
      theme: 'dark',
      customInstructions: 'Be brief.',
    });

    for (const data of [{ theme: 'neon' }, { owner_id: alice.id }, {}]) {
      const refused = await request.patch('/api/v1/me/preferences', { headers: as(alice), data });
      expect(refused.status(), JSON.stringify(data)).toBe(400);
    }
  });

  test('a deleted account’s still-valid token is refused', async ({ request, bob }) => {
    await deleteTestUser(bob);
    const response = await request.get('/api/v1/me', { headers: as(bob) });
    expect(response.status()).toBe(401);
  });

  test('requests without a valid token are refused', async ({ request, alice }) => {
    expect((await request.get('/api/v1/me')).status()).toBe(401);

    // Change one character of the signature (always to a different one).
    const token = alice.session.access_token;
    const forged = token.slice(0, -2) + (token.at(-2) === 'A' ? 'B' : 'A') + token.slice(-1);
    const response = await request.get('/api/v1/me', {
      headers: { authorization: `Bearer ${forged}` },
    });
    expect(response.status()).toBe(401);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('unauthorized');
  });
});

test.describe('conversations', () => {
  test('create, read, rename, pin, archive and delete', async ({ request, alice }) => {
    const created = await createConversation(request, alice, 'First chat');
    expect(created).toMatchObject({ title: 'First chat', pinned: false, archived: false });

    const renamed = await request.patch(`/api/v1/conversations/${created.id}`, {
      headers: as(alice),
      data: { title: 'Renamed', pinned: true },
    });
    expect(ConversationSchema.parse(await renamed.json())).toMatchObject({
      title: 'Renamed',
      pinned: true,
    });

    const archived = await request.patch(`/api/v1/conversations/${created.id}`, {
      headers: as(alice),
      data: { archived: true },
    });
    expect(ConversationSchema.parse(await archived.json()).archived).toBe(true);
    const active = ConversationPageSchema.parse(
      await (await request.get('/api/v1/conversations', { headers: as(alice) })).json(),
    );
    expect(active.items).toHaveLength(0);
    const archivedPage = ConversationPageSchema.parse(
      await (
        await request.get('/api/v1/conversations?archived=true', { headers: as(alice) })
      ).json(),
    );
    expect(archivedPage.items.map((item) => item.id)).toEqual([created.id]);

    const deleted = await request.delete(`/api/v1/conversations/${created.id}`, {
      headers: as(alice),
    });
    expect(deleted.status()).toBe(204);
    const gone = await request.get(`/api/v1/conversations/${created.id}`, { headers: as(alice) });
    expect(gone.status()).toBe(404);
  });

  test('pages through the sidebar without gaps or repeats, pinned first', async ({
    request,
    alice,
  }) => {
    const created = [];
    for (const title of ['one', 'two', 'three', 'four', 'five']) {
      created.push(await createConversation(request, alice, title));
    }
    const pinned = created[1];
    await request.patch(`/api/v1/conversations/${pinned?.id ?? ''}`, {
      headers: as(alice),
      data: { pinned: true },
    });

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=2&cursor=${cursor}` : '?limit=2';
      const page = ConversationPageSchema.parse(
        await (await request.get(`/api/v1/conversations${query}`, { headers: as(alice) })).json(),
      );
      seen.push(...page.items.map((item) => item.title));
      cursor = page.nextCursor;
    } while (cursor !== null);

    // Pinned first, then newest first.
    expect(seen).toEqual(['two', 'five', 'four', 'three', 'one']);
  });

  test('another user can neither see nor change someone’s conversation', async ({
    request,
    alice,
    bob,
  }) => {
    const secret = await createConversation(request, alice, 'Alice only');
    const url = `/api/v1/conversations/${secret.id}`;

    expect((await request.get(url, { headers: as(bob) })).status()).toBe(404);
    expect(
      (await request.patch(url, { headers: as(bob), data: { title: 'pwned' } })).status(),
    ).toBe(404);
    expect((await request.delete(url, { headers: as(bob) })).status()).toBe(404);
    const bobsList = ConversationPageSchema.parse(
      await (await request.get('/api/v1/conversations', { headers: as(bob) })).json(),
    );
    expect(bobsList.items).toHaveLength(0);

    // Alice's conversation is untouched.
    const still = ConversationSchema.parse(
      await (await request.get(url, { headers: as(alice) })).json(),
    );
    expect(still.title).toBe('Alice only');
  });

  test('a conversation cannot be filed under another user’s project', async ({
    request,
    alice,
    bob,
  }) => {
    const project = await asUser(alice, '/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Alice project' }),
    });
    expect(project.status).toBe(201);
    const [{ id: projectId }] = (await project.json()) as [{ id: string }];

    const response = await request.post('/api/v1/conversations', {
      headers: as(bob),
      data: { title: 'sneaky', projectId },
    });
    expect(response.status()).toBe(404);

    const own = await request.post('/api/v1/conversations', {
      headers: as(alice),
      data: { title: 'filed', projectId },
    });
    expect(ConversationSchema.parse(await own.json()).projectId).toBe(projectId);
  });
});

test.describe('limits', () => {
  test('one person can start at most 10 answers a minute', async ({ request, alice }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'An API check: one browser is enough.');
    await completeOnboarding(alice, TERMS_VERSION);

    // Each try asks for an answer in a conversation that doesn't exist: it counts against the
    // limit, then fails without calling a model. The limiter's minutes follow the clock, so one
    // may end during the test; the refusal then comes later, but it still comes.
    const statuses: number[] = [];
    while (statuses.length < 21 && !statuses.includes(429)) {
      const response = await request.post(`/api/v1/conversations/${crypto.randomUUID()}/messages`, {
        headers: as(alice),
        data: { content: 'Hello', parentId: null },
      });
      statuses.push(response.status());
      if (response.status() === 429) {
        expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('rate_limited');
      }
    }

    const refused = statuses.indexOf(429);
    expect(refused, `statuses: ${statuses.join(' ')}`).toBeGreaterThanOrEqual(10);
    expect(statuses.slice(0, refused).every((status) => status === 404)).toBe(true);
  });
});

test.describe('models', () => {
  test('lists the models, and only those or Auto can be chosen', async ({
    request,
    alice,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'An API check: one browser is enough.');
    await completeOnboarding(alice, TERMS_VERSION);

    const listed = await request.get('/api/v1/models', { headers: as(alice) });
    expect(listed.status()).toBe(200);
    // `pnpm preview` offers the offline models only.
    const { models } = ModelListSchema.parse(await listed.json());
    expect(models.map((model) => [model.id, model.status, model.blocked])).toEqual([
      ['scripted:scripted-chat', 'ready', null],
      ['scripted:scripted-fast', 'ready', null],
    ]);

    const created = await request.post('/api/v1/conversations', {
      headers: as(alice),
      data: { modelPreference: 'scripted:scripted-fast' },
    });
    expect(created.status()).toBe(201);
    const conversation = ConversationSchema.parse(await created.json());
    expect(conversation.modelPreference).toBe('scripted:scripted-fast');

    const path = `/api/v1/conversations/${conversation.id}`;
    const unknown = await request.patch(path, {
      headers: as(alice),
      data: { modelPreference: 'groq:openai/gpt-oss-120b' },
    });
    expect(unknown.status()).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await unknown.json()).error.message).toBe(
      'That model isn’t available here. Choose another, or Auto.',
    );
    for (const modelPreference of ['auto', null]) {
      const changed = await request.patch(path, { headers: as(alice), data: { modelPreference } });
      expect(changed.status()).toBe(200);
      expect(ConversationSchema.parse(await changed.json()).modelPreference).toBe(modelPreference);
    }

    const unknownDefault = await request.patch('/api/v1/me/preferences', {
      headers: as(alice),
      data: { defaultModel: 'groq:openai/gpt-oss-120b' },
    });
    expect(unknownDefault.status()).toBe(400);
    const newDefault = await request.patch('/api/v1/me/preferences', {
      headers: as(alice),
      data: { defaultModel: 'scripted:scripted-fast' },
    });
    expect(newDefault.status()).toBe(200);
    expect(PreferencesSchema.parse(await newDefault.json()).defaultModel).toBe(
      'scripted:scripted-fast',
    );
  });

  test("counts each person's answers today against the cap", async ({
    request,
    alice,
    bob,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'An API check: one browser is enough.');
    await completeOnboarding(alice, TERMS_VERSION);
    await completeOnboarding(bob, TERMS_VERSION);
    const usage = async (user: TestUser) => {
      const response = await request.get('/api/v1/me/usage', { headers: as(user) });
      expect(response.status()).toBe(200);
      return DailyUsageSchema.parse(await response.json());
    };

    const before = await usage(alice);
    expect(before).toMatchObject({ messages: 0, cap: 40, fullCap: 40 });
    // The count starts again at midnight UTC.
    expect(Date.parse(before.resetsAt) % 86_400_000).toBe(0);
    expect(Date.parse(before.resetsAt) - Date.now()).toBeLessThanOrEqual(86_400_000);

    const conversation = await createConversation(request, alice, 'Counted');
    const answer = await request.post(`/api/v1/conversations/${conversation.id}/messages`, {
      headers: as(alice),
      data: { content: 'Hello', parentId: null },
    });
    expect(answer.status()).toBe(200);
    expect(await answer.text()).toContain('event: done');

    expect((await usage(alice)).messages).toBe(1);
    expect((await usage(bob)).messages).toBe(0);
  });
});
