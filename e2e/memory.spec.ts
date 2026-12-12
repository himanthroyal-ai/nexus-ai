import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  ConversationSchema,
  MeResponseSchema,
  MemoryListSchema,
  TERMS_VERSION,
  type MemoryItem,
} from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from './support/supabase';

/*
 * Memory, end to end (Phase 5), against the offline models (`pnpm preview`): a message marked
 * [[remember]] makes the offline extraction propose it as a memory, and the offline embedder
 * finds memories that share words with a question. Remembering happens just after an answer,
 * so tests wait for the memory to appear.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

async function ask(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

async function answersDone(page: Page, count = 1) {
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(count);
}

async function memories(request: APIRequestContext, user: TestUser): Promise<MemoryItem[]> {
  const response = await request.get('/api/v1/memories', {
    headers: { authorization: user.bearer },
  });
  expect(response.status()).toBe(200);
  return MemoryListSchema.parse(await response.json()).memories;
}

/** Waits until the user's memories hold `content` (remembering runs after the answer). */
async function remembered(request: APIRequestContext, user: TestUser, content: string) {
  await expect
    .poll(async () => (await memories(request, user)).map((memory) => memory.content))
    .toContain(content);
}

/** Says something to remember in a chat of its own, through the API, and waits for it. */
async function tellToRemember(request: APIRequestContext, user: TestUser, content: string) {
  const headers = { authorization: user.bearer };
  const created = await request.post('/api/v1/conversations', { headers, data: {} });
  const { id } = ConversationSchema.parse(await created.json());
  const answer = await request.post(`/api/v1/conversations/${id}/messages`, {
    headers,
    data: { content: `[[remember]] ${content}`, parentId: null },
  });
  expect(answer.status()).toBe(200);
  await remembered(request, user, content);
}

test.describe('memory', () => {
  test('remembers what it is told, and an answer in another chat shows it used it', async ({
    memberPage: page,
    member,
    request,
  }) => {
    await page.goto('/chat');
    await ask(page, '[[remember]] My favourite colour is teal');
    await answersDone(page);
    await remembered(request, member, 'My favourite colour is teal');

    await page.goto('/chat');
    await ask(page, 'What is my favourite colour?');
    await answersDone(page);

    await page.getByRole('button', { name: 'Used 1 memory' }).click();
    const used = page.getByRole('dialog');
    await expect(used.getByText('Memories this answer used')).toBeVisible();
    await expect(used.getByRole('listitem')).toHaveText(['About you:My favourite colour is teal']);

    // The answer keeps the record: a reload shows it too.
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Used 1 memory' })).toBeVisible();
  });

  test('the Memory page lists, pins, edits and forgets memories', async ({
    memberPage: page,
    member,
    request,
    consoleGuard,
  }) => {
    // The refused edit below is the server's 400, which the browser logs.
    consoleGuard.allow(/status of 400 .*\/api\/v1\/memories\//);
    await tellToRemember(request, member, 'I grow tomatoes on my balcony');
    await page.goto('/memory');
    await expect(page).toHaveTitle('Memory · NEXUS AI');

    const group = page.getByRole('region', { name: 'About you' });
    const row = group.getByRole('listitem').filter({ hasText: 'I grow tomatoes' });
    await expect(row).toContainText('Not used yet');

    // A pin shows at once, before the server has it: wait for it, as the page reloads below.
    const pinSaved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && response.url().includes('/api/v1/memories/'),
    );
    await row.getByRole('button', { name: 'Pin' }).click();
    await expect(row.getByRole('button', { name: 'Pin' })).toHaveAttribute('aria-pressed', 'true');
    expect((await pinSaved).status()).toBe(200);

    // While a memory is edited, its text is in the field: one memory is edited at a time.
    const editor = group.getByRole('textbox', { name: 'Edit the memory' });
    await row.getByRole('button', { name: 'Edit' }).click();
    await editor.fill('Grows cherry tomatoes');
    await group.getByRole('button', { name: 'Save' }).click();
    await expect(group.getByText('Grows cherry tomatoes')).toBeVisible();
    // A memory can't hold a password, however it is written.
    const edited = group.getByRole('listitem').filter({ hasText: 'Grows cherry tomatoes' });
    await edited.getByRole('button', { name: 'Edit' }).click();
    await editor.fill('My password is hunter2');
    await group.getByRole('button', { name: 'Save' }).click();
    await expect(
      group.getByText('A memory can’t hold passwords, codes, keys or tokens.'),
    ).toBeVisible();
    await group.getByRole('button', { name: 'Cancel' }).click();

    await page.reload();
    const saved = page.getByRole('listitem').filter({ hasText: 'Grows cherry tomatoes' });
    await expect(saved.getByRole('button', { name: 'Pin' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await saved.getByRole('button', { name: 'Forget' }).click();
    await expect(page.getByText('Nothing remembered yet')).toBeVisible();
    // The memory leaves the list at once; the notice comes once the server has forgotten it.
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Forgotten.');
    expect(await memories(request, member)).toEqual([]);
  });

  test('forgets everything once confirmed', async ({ memberPage: page, member, request }) => {
    await tellToRemember(request, member, 'I play the violin');
    await tellToRemember(request, member, 'I live near the sea');
    await page.goto('/memory');
    await expect(page.getByText('2 of 500')).toBeVisible();

    await page.getByRole('button', { name: 'Forget everything' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('forget all 2 memories');
    await dialog.getByRole('button', { name: 'Forget everything' }).click();

    await expect(page.getByText('Nothing remembered yet')).toBeVisible();
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Forgot 2 memories.');
    expect(await memories(request, member)).toEqual([]);
  });

  test('remembers nothing new while memory is switched off', async ({
    memberPage: page,
    member,
    request,
  }) => {
    await page.goto('/memory');
    const remembering = page.getByRole('switch', { name: 'Use memories in answers' });
    await remembering.click();
    await expect(remembering).toHaveAttribute('aria-checked', 'false');
    await expect(
      page.getByRole('switch', { name: 'Remember new things automatically' }),
    ).toBeDisabled();

    await page.goto('/chat');
    await ask(page, '[[remember]] I collect stamps');
    await answersDone(page);
    // Remembering would have finished within a moment of the answer.
    await page.waitForTimeout(2_000);
    expect(await memories(request, member)).toEqual([]);

    const me = MeResponseSchema.parse(
      await (await request.get('/api/v1/me', { headers: { authorization: member.bearer } })).json(),
    );
    expect(me.preferences.memoryEnabled).toBe(false);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the Memory page has no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      member,
      request,
    }) => {
      await page.addInitScript((value) => {
        localStorage.setItem('nexus-theme', value);
      }, theme);
      await tellToRemember(request, member, 'I prefer tea to coffee');
      await page.goto('/memory');
      await expect(page.getByRole('main').getByText('I prefer tea to coffee')).toBeVisible();

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations
          .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
          .map((violation) => ({
            id: violation.id,
            targets: violation.nodes.map((node) => node.target.join(' ')),
          })),
      ).toEqual([]);
    });
  }
});

test.describe('memory: isolation and policy (API)', () => {
  test('another user can neither see, change nor forget someone’s memories', async ({
    request,
    member,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'An API check: one browser is enough.');
    await tellToRemember(request, member, 'I am training for a triathlon');
    const [mine] = await memories(request, member);
    if (!mine) throw new Error('The memory was not saved');

    const stranger = await createTestUser('memory-stranger');
    try {
      await completeOnboarding(stranger, TERMS_VERSION);
      const headers = { authorization: stranger.bearer };
      expect(await memories(request, stranger)).toEqual([]);
      const edit = await request.patch(`/api/v1/memories/${mine.id}`, {
        headers,
        data: { pinned: true },
      });
      expect(edit.status()).toBe(404);
      const forget = await request.delete(`/api/v1/memories/${mine.id}`, { headers });
      expect(forget.status()).toBe(404);
      const everything = await request.delete('/api/v1/memories', { headers });
      expect(await everything.json()).toEqual({ forgotten: 0 });
    } finally {
      await deleteTestUser(stranger);
    }
    expect(await memories(request, member)).toEqual([mine]);
  });

  test('a secret is never stored, even when the user asks', async ({
    request,
    member,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'An API check: one browser is enough.');
    const headers = { authorization: member.bearer };
    const created = await request.post('/api/v1/conversations', { headers, data: {} });
    const { id } = ConversationSchema.parse(await created.json());
    await request.post(`/api/v1/conversations/${id}/messages`, {
      headers,
      data: { content: '[[remember]] My wifi password is Sunny2026!', parentId: null },
    });
    // And something harmless right after, to know remembering has run; then a moment more.
    await tellToRemember(request, member, 'I like long walks');
    await new Promise((resolve) => setTimeout(resolve, 1_000));

    const contents = (await memories(request, member)).map((memory) => memory.content);
    expect(contents).toEqual(['I like long walks']);
  });
});
