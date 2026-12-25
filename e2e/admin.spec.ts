import type { APIRequestContext, Page } from '@playwright/test';
import {
  AdminOverviewSchema,
  ConversationSchema,
  ErrorEnvelopeSchema,
  ModelListSchema,
} from '@nexus/shared';
import { expect as baseExpect, signInAs, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';
import type { TestUser } from './support/supabase';

/*
 * The admin page (Phase 9), against the offline models (`pnpm preview`). Switching a model off
 * applies to everyone, so this file runs on its own after every other one (the `admin`
 * project in playwright.config.ts), one test at a time.
 */

test.describe.configure({ mode: 'serial' });

const expect = baseExpect.configure({ timeout: 20_000 });

const CHAT = 'scripted:scripted-chat';
const FAST = 'scripted:scripted-fast';

/** What a chat that chose the switched-off model is told. */
const FALLBACK =
  'The offline model scripted-chat was unavailable, so the offline model scripted-fast answered.';

const headers = (user: TestUser) => ({ authorization: user.bearer });

/** Every offline model on again, whatever a test left. */
async function allOn(request: APIRequestContext, user: TestUser) {
  for (const modelId of [CHAT, FAST]) {
    const response = await request.post('/api/v1/admin/model-switches', {
      headers: headers(user),
      data: { modelId, enabled: true },
    });
    expect(response.status()).toBe(200);
  }
}

/** One answer in a chat of its own, through the API: a call the statistics count. */
async function oneAnswer(request: APIRequestContext, user: TestUser, modelPreference?: string) {
  const created = await request.post('/api/v1/conversations', {
    headers: headers(user),
    data: modelPreference === undefined ? {} : { modelPreference },
  });
  const { id } = ConversationSchema.parse(await created.json());
  const answer = await request.post(`/api/v1/conversations/${id}/messages`, {
    headers: headers(user),
    data: { content: 'Say hello', parentId: null },
  });
  expect(answer.status()).toBe(200);
  await answer.body();
  return id;
}

async function signedIn(page: Page, user: TestUser, baseURL: string | undefined) {
  await signInAs(page, user, new URL(baseURL ?? '').origin);
}

/** The page's own alerts: Next's route announcer is one too, empty. */
const alerts = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/u });
/** What the page says after a switch (the sidebar has live regions of its own). */
const notice = (page: Page) => page.getByRole('status').filter({ hasText: /^Scripted chat is/u });
const models = (page: Page) => page.getByRole('region', { name: 'Models' });
const modelSwitch = (page: Page, name: string) =>
  models(page).getByRole('switch', { name, exact: true });

test.describe('admin', () => {
  test('refuses a member, on the API and on the page, and shows them no link to it', async ({
    memberPage: page,
    member,
    request,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 403 .*\/api\/v1\/admin\?days=7\)$/);
    const overview = await request.get('/api/v1/admin', { headers: headers(member) });
    expect(overview.status()).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await overview.json()).error.message).toBe(
      'This is for administrators only.',
    );
    const switched = await request.post('/api/v1/admin/model-switches', {
      headers: headers(member),
      data: { modelId: CHAT, enabled: false },
    });
    expect(switched.status()).toBe(403);

    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Usage', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);

    await page.goto('/admin');
    await expect(alerts(page)).toHaveText(
      'This page is for administrators. Your account isn’t one.',
    );
    await expect(models(page)).toHaveCount(0);
  });

  test('shows an administrator the models, their calls, the database and the evaluations', async ({
    page,
    admin,
    request,
    baseURL,
  }) => {
    await allOn(request, admin);
    await oneAnswer(request, admin);
    await signedIn(page, admin, baseURL);

    await page.goto('/');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Admin', exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin$/u);
    await expect(page).toHaveTitle(/^Admin/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Admin' })).toBeVisible();

    // The API's status, moved here from the home page, and checked again on demand.
    const status = page.getByRole('region', { name: 'System status' });
    await expect(status).toContainText('test'); // the environment the API reports
    await expect(status).toContainText(/\d+ ms/u);
    const healthCall = page.waitForResponse('**/api/v1/health');
    await status.getByRole('button', { name: 'Check again' }).click();
    expect((await healthCall).status()).toBe(200);

    await expect(modelSwitch(page, 'Scripted chat')).toBeChecked();
    await expect(modelSwitch(page, 'Scripted fast')).toBeChecked();
    await expect(
      models(page).getByRole('meter', { name: 'Free allowance left today, all models' }),
    ).toHaveAttribute('aria-valuetext', /^\d+%$/u);

    // The answer just written is among the calls.
    const calls = page.getByRole('region', { name: 'Calls by model' });
    await expect(calls.getByRole('rowheader', { name: 'Scripted chat' })).toBeVisible();
    await page.getByRole('button', { name: '30 days' }).click();
    await expect(page.getByRole('button', { name: '30 days' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(calls.getByRole('rowheader', { name: 'Scripted chat' })).toBeVisible();

    await expect(
      page.getByRole('region', { name: 'Database' }).getByRole('meter', { name: 'Database size' }),
    ).toHaveAttribute('aria-valuetext', /^\d+\.\d MB of 500\.0 MB/u);

    const evaluations = page.getByRole('region', { name: 'Latest evaluations' });
    // One for each entry of packages/eval/src/latest.ts.
    await expect(evaluations.getByRole('listitem')).toHaveCount(13);
    await expect(evaluations.getByText('34/37 (91.9%)')).toBeVisible();

    // The same through the API, checked against the contract.
    const response = await request.get('/api/v1/admin?days=1', { headers: headers(admin) });
    expect(response.status()).toBe(200);
    const body = AdminOverviewSchema.parse(await response.json());
    expect(body.models.map((model) => [model.id, model.enabled, model.configured])).toEqual([
      [CHAT, true, true],
      [FAST, true, true],
    ]);
    expect(body.stats.days).toBe(1);

    // Phone-sized, nothing runs off the side.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(modelSwitch(page, 'Scripted chat')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('switches a model off for everyone, keeps one on, and switches it on again', async ({
    page,
    admin,
    member,
    browser,
    request,
    baseURL,
    consoleGuard,
  }) => {
    // Refusing to switch off the last model on.
    consoleGuard.allow(/status of 409 .*\/api\/v1\/admin\/model-switches\)$/u);
    await allOn(request, admin);
    // A chat that chose the model, before it is switched off.
    const chosen = await oneAnswer(request, member, CHAT);
    await signedIn(page, admin, baseURL);
    // The member, in a browser of their own.
    const memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();
    await signedIn(memberPage, member, baseURL);

    const composer = memberPage.getByRole('textbox', { name: 'Message NEXUS' });
    const approval = memberPage.getByRole('region', { name: 'Approve this?' });
    try {
      // A task waiting for the member's approval, begun by the model about to be switched off.
      await memberPage.goto(`/chat?id=${chosen}`);
      // The chat has loaded: its first answer is there.
      await expect(memberPage.getByText('You said: “Say hello”', { exact: false })).toBeVisible();
      await composer.fill(
        'Remember that I like green tea. [[tool:save_memory {"content":"Likes green tea"}]]',
      );
      await composer.press('Enter');
      await expect(approval).toBeVisible();

      await page.goto('/admin');
      await modelSwitch(page, 'Scripted chat').click();
      const dialog = page.getByRole('alertdialog', { name: 'Switch off Scripted chat?' });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      await expect(modelSwitch(page, 'Scripted chat')).toBeChecked();

      await modelSwitch(page, 'Scripted chat').click();
      await dialog.getByRole('button', { name: 'Switch off' }).click();
      await expect(dialog).toBeHidden();
      await expect(modelSwitch(page, 'Scripted chat')).not.toBeChecked();
      await expect(notice(page)).toHaveText(
        'Scripted chat is switched off. Chats that chose it get another model.',
      );

      // The last one stays on.
      await modelSwitch(page, 'Scripted fast').click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Switch off' }).click();
      await expect(alerts(page)).toHaveText(
        'Keep at least one model on: with none, nobody can chat.',
      );
      await expect(modelSwitch(page, 'Scripted fast')).toBeChecked();

      // Everyone else: the model is listed as switched off, and can't be chosen.
      const listed = await request.get('/api/v1/models', { headers: headers(member) });
      const { models: options } = ModelListSchema.parse(await listed.json());
      expect(options.map((option) => [option.id, option.blocked])).toEqual([
        [CHAT, 'switched_off'],
        [FAST, null],
      ]);
      // The task goes on once approved, with the other model, and says so.
      await approval.getByRole('button', { name: 'Approve' }).click();
      await expect(approval).toBeHidden();
      await expect(memberPage.getByText(FALLBACK)).toHaveCount(1);

      await memberPage.reload();
      await expect(memberPage.getByText(FALLBACK)).toHaveCount(1);
      await memberPage.getByRole('button', { name: /^Model: / }).click();
      const choice = memberPage.getByRole('menuitemradio', { name: /^Scripted chat/ });
      await expect(choice).toContainText('Switched off by the administrator');
      await expect(choice).toHaveAttribute('aria-disabled', 'true');
      await memberPage.keyboard.press('Escape');

      // So is the chat's next message.
      await composer.fill('And now?');
      await composer.press('Enter');
      await expect(memberPage.getByText('You said: “And now?”')).toBeVisible();
      await expect(memberPage.getByText(FALLBACK)).toHaveCount(2);

      // On again at once, without asking.
      await modelSwitch(page, 'Scripted chat').click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(modelSwitch(page, 'Scripted chat')).toBeChecked();
      await expect(notice(page)).toHaveText('Scripted chat is on again.');
      const again = await request.get('/api/v1/models', { headers: headers(member) });
      const { models: after } = ModelListSchema.parse(await again.json());
      expect(after.map((option) => option.blocked)).toEqual([null, null]);
    } finally {
      await allOn(request, admin);
      await memberContext.close();
    }
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`has no serious accessibility issues, ${theme}`, async ({
      page,
      admin,
      request,
      baseURL,
    }) => {
      await allOn(request, admin);
      await useTheme(page, theme);
      await signedIn(page, admin, baseURL);
      await page.goto('/admin');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      await expect(modelSwitch(page, 'Scripted chat')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      // And with the confirmation open.
      await modelSwitch(page, 'Scripted chat').click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      expect(await seriousViolations(page, [], '[role="alertdialog"]')).toEqual([]);
      await page.getByRole('button', { name: 'Cancel' }).click();
    });
  }
});
