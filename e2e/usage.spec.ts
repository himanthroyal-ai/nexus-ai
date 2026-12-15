import type { APIRequestContext } from '@playwright/test';
import { ConversationSchema, UsageHistorySchema } from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';
import type { TestUser } from './support/supabase';

/*
 * The Usage page (Phase 9), against the offline models (`pnpm preview`): today's use against
 * the daily limits, the last 30 days as charts, and the same numbers as a table.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

/** One answer in a chat of its own, through the API: it counts as today's message. */
async function oneAnswer(request: APIRequestContext, user: TestUser) {
  const headers = { authorization: user.bearer };
  const created = await request.post('/api/v1/conversations', { headers, data: {} });
  const { id } = ConversationSchema.parse(await created.json());
  const answer = await request.post(`/api/v1/conversations/${id}/messages`, {
    headers,
    data: { content: 'Say hello', parentId: null },
  });
  expect(answer.status()).toBe(200);
  await answer.body();
}

test.describe('usage', () => {
  test("shows today's message against the limit, in the charts and in the table", async ({
    memberPage: page,
    member,
    request,
    isMobile,
  }) => {
    await oneAnswer(request, member);

    await page.goto('/');
    // Small screens keep the sidebar in a drawer.
    if (isMobile) await page.getByRole('button', { name: 'Open navigation' }).click();
    const sidebar = isMobile ? page.getByRole('dialog', { name: 'Navigation' }) : page;
    await sidebar
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Usage', exact: true })
      .click();
    await expect(page).toHaveURL(/\/usage$/u);
    await expect(page).toHaveTitle(/^Usage/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible();

    const today = page.getByRole('region', { name: 'Today' });
    await expect(today.getByRole('meter', { name: 'Messages' })).toHaveAttribute(
      'aria-valuetext',
      /^1 of \d+$/u,
    );
    await expect(today.getByRole('meter', { name: 'Pictures' })).toHaveAttribute(
      'aria-valuetext',
      '0 of 40',
    );
    await expect(today.getByText(/^The daily limits start again /u)).toBeVisible();

    // The Messages chart, read with the keyboard: today first, then the day before.
    const days = page.getByRole('region', { name: 'The last 30 days' });
    await expect(days.getByRole('figure')).toHaveCount(5);
    const chart = days.getByRole('group', { name: /^Messages, day by day/u });
    await chart.focus();
    const readout = days.getByRole('figure').first().locator('[aria-live="polite"]');
    await expect(readout).toHaveText('Today: 1 message');
    await page.keyboard.press('ArrowLeft');
    await expect(readout).toHaveText(/^\d{1,2} \w{3}: 0 messages$|^\w{3} \d{1,2}: 0 messages$/u);

    // The table: newest first, today with its one message.
    await page.getByText('Show every day as a table').click();
    const table = page.getByRole('table', { name: 'Your use each day, newest first' });
    await expect(table.getByRole('row')).toHaveCount(31);
    const todayRow = table.getByRole('row').nth(1);
    await expect(todayRow.getByRole('rowheader')).toHaveText('Today');
    await expect(todayRow.getByRole('cell').first()).toHaveText('1');
  });

  test('the API gives 30 days, oldest first, only to the signed-in user', async ({
    member,
    request,
  }) => {
    await oneAnswer(request, member);
    const response = await request.get('/api/v1/me/usage/history', {
      headers: { authorization: member.bearer },
    });
    expect(response.status()).toBe(200);
    const history = UsageHistorySchema.parse(await response.json());
    expect(history.days).toHaveLength(30);
    expect(history.days.at(-1)?.day).toBe(history.today);
    expect(history.days.at(-1)?.messages).toBe(1);
    expect(history.days.at(-1)?.tokens).toBeGreaterThan(0);
    expect(history.days.slice(0, -1).every((day) => day.messages === 0)).toBe(true);
    expect(history.limits).toMatchObject({ webSearches: 15, speechSeconds: 900, pictures: 40 });
    expect(new Date(history.resetsAt).getUTCHours()).toBe(0);

    const anonymous = await request.get('/api/v1/me/usage/history');
    expect(anonymous.status()).toBe(401);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the Usage page has no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      member,
      request,
    }) => {
      await oneAnswer(request, member);
      await useTheme(page, theme);
      await page.goto('/usage');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      await expect(page.getByRole('meter', { name: 'Messages' })).toBeVisible();
      await page.getByText('Show every day as a table').click();
      await expect(page.getByRole('table')).toBeVisible();
      // A chart's tooltip too, shown by focusing the chart.
      await page.getByRole('group', { name: /^Messages, day by day/u }).focus();
      expect(await seriousViolations(page)).toEqual([]);
    });
  }
});
