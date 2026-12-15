import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';

/*
 * The states every screen designs (UI_DESIGN): offline, an error with the trace id and Try
 * again, and today's messages used up. Offline is the browser's own (Playwright's emulation);
 * a failure and a used-up limit are stubbed answers, so no limit is spent.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
const send = (page: Page) => page.getByRole('button', { name: 'Send message' });

/** Answers the memories with a failure, carrying a trace id, until `fail` says otherwise. */
async function failMemories(page: Page, fail: () => boolean) {
  await page.route('**/api/v1/memories', async (route) => {
    if (!fail()) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'provider_unavailable',
          message: 'Something is down.',
          traceId: 'feedfacefeedfacefeedfacefeedface',
          retryable: true,
        },
      }),
    });
  });
}

/** Today's messages, all used. */
async function usedUp(page: Page) {
  await page.route('**/api/v1/me/usage', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        messages: 40,
        cap: 40,
        fullCap: 40,
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    }),
  );
}

test.describe('screen states', () => {
  test('says when the browser is offline, and holds a message until it is back', async ({
    memberPage: page,
    consoleGuard,
  }) => {
    // Requests made while offline fail, as they should.
    consoleGuard.allow(/ERR_INTERNET_DISCONNECTED/u);
    await page.goto('/chat');
    await expect(page.getByRole('heading', { level: 1, name: /How can I help/u })).toBeVisible();
    await composer(page).fill('Are you there?');

    await page.context().setOffline(true);
    await expect(page.getByText(/^You’re offline\. What’s here stays/u)).toBeVisible();
    await expect(
      page.getByText('You’re offline. Your message waits here until you’re connected.'),
    ).toBeVisible();
    await expect(send(page)).toBeDisabled();
    await composer(page).press('Enter');
    await expect(composer(page)).toHaveValue('Are you there?');

    await page.context().setOffline(false);
    await expect(page.getByText(/^You’re offline/u)).toHaveCount(0);
    await composer(page).press('Enter');
    await expect(page.getByText('You said: “Are you there?”', { exact: false })).toBeVisible();
  });

  test('shows a failed load with why, its trace id and Try again', async ({
    memberPage: page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 503 .*\/api\/v1\/memories\)$/u);
    let fail = true;
    await failMemories(page, () => fail);

    await page.goto('/memory');
    await expect(page.getByRole('alert').filter({ hasText: /\S/u })).toHaveText(
      'Your memories couldn’t be loaded.',
    );
    await expect(page.getByText('feedfacefeedfacefeedfacefeedface')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Nothing remembered yet')).toBeVisible();
  });

  test('says when today’s messages are used up, and when they start again', async ({
    memberPage: page,
  }) => {
    await usedUp(page);
    await page.goto('/chat');
    await composer(page).fill('One more?');
    await expect(
      page.getByText(/^You’ve used today’s 40 messages\. They start again/u),
    ).toBeVisible();
    await expect(send(page)).toBeDisabled();
    await expect(composer(page)).toHaveAttribute('aria-describedby', 'composer-held');
    await page.getByRole('link', { name: 'See your usage' }).click();
    await expect(page).toHaveURL(/\/usage$/u);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the states have no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      consoleGuard,
    }) => {
      consoleGuard.allow(/status of 503 .*\/api\/v1\/memories\)$/u);
      consoleGuard.allow(/ERR_INTERNET_DISCONNECTED/u);
      await useTheme(page, theme);
      await failMemories(page, () => true);
      await usedUp(page);

      await page.goto('/memory');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      await expect(page.getByText('feedfacefeedfacefeedfacefeedface')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await page.goto('/chat');
      await composer(page).fill('One more?');
      await expect(page.getByText(/^You’ve used today’s 40 messages/u)).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await page.context().setOffline(true);
      await expect(page.getByText(/^You’re offline\. What’s here stays/u)).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });
  }
});
