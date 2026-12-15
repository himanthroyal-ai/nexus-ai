import type { Browser, Page } from '@playwright/test';
import { ErrorEnvelopeSchema } from '@nexus/shared';
import { expect as baseExpect, signInAs, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';
import {
  asUser,
  banTestUser,
  refreshTokenWorks,
  signInAgain,
  type TestUser,
} from './support/supabase';
import { totpCode } from './support/totp';

/*
 * Settings → Security, end to end (Phase 9): two-factor sign-in with an authenticator app, and
 * signing out every other device. Each test also checks that the API and the database (not
 * just the page) refuse what they should: a token that skipped the second factor, and a
 * signed-out device's token that hasn't expired yet, and a banned account's (Phase 10).
 */

const expect = baseExpect.configure({ timeout: 15_000 });

const security = (page: Page) => page.getByRole('region', { name: 'Security' });

/** A code that isn't the current one. */
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

/** Turns two-factor sign-in on from the Security section; returns the setup key. */
async function turnOnTwoFactor(page: Page): Promise<string> {
  const section = security(page);
  await section.getByRole('button', { name: 'Turn on' }).click();
  await expect(section.getByRole('img', { name: /QR code/u })).toBeVisible();
  const secret = (await section.getByLabel('Setup key').textContent())?.trim() ?? '';
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/u);
  await section.getByRole('textbox', { name: /6-digit code/u }).fill(totpCode(secret));
  await section.getByRole('button', { name: 'Turn on' }).click();
  await expect(section.getByRole('status')).toHaveText(/^Two-factor sign-in is on/u);
  return secret;
}

/**
 * `user` signed in on another device: a new browser context, watched for console errors. A
 * wrong code is sent on purpose, and the browser logs Auth's 422 answer to it; nothing else may.
 */
async function otherDevice(
  browser: Browser,
  user: TestUser,
  origin: string,
  theme?: 'dark' | 'light',
) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && !text.includes('status of 422')) errors.push(text);
  });
  page.on('pageerror', (error) => errors.push(error.message));
  if (theme) await useTheme(page, theme);
  await signInAs(page, user, origin);
  return { context, page, errors };
}

test.describe('security settings', () => {
  test('two-factor sign-in: turned on here, asked for at the next sign-in, turned off', async ({
    memberPage: page,
    member,
    request,
    browser,
    baseURL,
  }) => {
    await page.goto('/settings#security');
    const secret = await turnOnTwoFactor(page);
    await expect(security(page).getByText('On', { exact: true })).toBeVisible();

    // A new sign-in that hasn't entered the code: the API and the database both refuse it.
    const second = await signInAgain(member);
    const refused = await request.get('/api/v1/me', { headers: { authorization: second.bearer } });
    expect(refused.status()).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await refused.json()).error.code).toBe(
      'second_factor_required',
    );
    expect(await (await asUser(second, '/profiles?select=id')).json()).toEqual([]);

    // In a browser, the app sends it to the sign-in page, which asks for the code.
    const device = await otherDevice(browser, second, new URL(baseURL ?? '').origin);
    await device.page.goto('/settings');
    await expect(device.page).toHaveURL(/\/sign-in\?next=%2Fsettings$/u);
    await expect(device.page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
    const code = device.page.getByRole('textbox', { name: '6-digit code' });
    await code.fill(wrongCode(totpCode(secret)));
    await device.page.getByRole('button', { name: 'Continue' }).click();
    // Filtered: Next.js's route announcer is an alert too.
    await expect(device.page.getByRole('alert').filter({ hasText: /didn’t work/u })).toBeVisible();
    await code.fill(totpCode(secret));
    await device.page.getByRole('button', { name: 'Continue' }).click();
    await expect(device.page).toHaveURL(/\/settings$/u);
    await expect(security(device.page).getByText('On', { exact: true })).toBeVisible();
    expect(device.errors).toEqual([]);
    await device.context.close();

    // Turned off, after asking; a new sign-in needs no code again.
    await security(page).getByRole('button', { name: 'Turn off' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Turn off' }).click();
    await expect(dialog).toBeHidden();
    await expect(security(page).getByRole('status')).toHaveText('Two-factor sign-in is off.');
    await expect(security(page).getByRole('button', { name: 'Turn on' })).toBeVisible();
    const third = await signInAgain(member);
    const me = await request.get('/api/v1/me', { headers: { authorization: third.bearer } });
    expect(me.status()).toBe(200);
  });

  test('signs out every other device, whose unexpired token then gets nothing', async ({
    memberPage: page,
    member,
    request,
  }) => {
    const other = await signInAgain(member);
    await page.goto('/settings#security');
    const list = security(page).getByRole('list', { name: 'Signed-in devices' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByRole('listitem').first()).toContainText('This device');

    await security(page).getByRole('button', { name: 'Sign out of other devices' }).click();
    await expect(security(page).getByRole('status')).toHaveText('Signed out of 1 other device.');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(
      security(page).getByRole('button', { name: 'Sign out of other devices' }),
    ).toBeDisabled();

    // Its access token hasn't expired, yet neither the API nor the database answers it, and
    // its refresh token is dead.
    const me = await request.get('/api/v1/me', { headers: { authorization: other.bearer } });
    expect(me.status()).toBe(401);
    expect(await (await asUser(other, '/profiles?select=id')).json()).toEqual([]);
    expect(await refreshTokenWorks(other.session.refresh_token)).toBe(false);
    // This device carries on.
    const mine = await request.get('/api/v1/me', { headers: { authorization: member.bearer } });
    expect(mine.status()).toBe(200);
  });

  test('a banned account gets nothing, though its token has not expired (Phase 10)', async ({
    member,
    request,
  }) => {
    const before = await request.get('/api/v1/me', { headers: { authorization: member.bearer } });
    expect(before.status()).toBe(200);

    await banTestUser(member);

    // Auth stops the refresh token; the database refuses the access token at once.
    const me = await request.get('/api/v1/me', { headers: { authorization: member.bearer } });
    expect(me.status()).toBe(401);
    expect(await (await asUser(member, '/profiles?select=id')).json()).toEqual([]);
    const write = await asUser(member, '/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'While banned' }),
    });
    expect(write.status).toBe(403);
    expect(await refreshTokenWorks(member.session.refresh_token)).toBe(false);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`setting up and entering a code have no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      member,
      browser,
      baseURL,
    }) => {
      await useTheme(page, theme);
      await page.goto('/settings#security');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      const section = security(page);
      await section.getByRole('button', { name: 'Turn on' }).click();
      await expect(section.getByRole('img', { name: /QR code/u })).toBeVisible();
      // With a problem showing, too.
      await section.getByRole('textbox', { name: /6-digit code/u }).fill('12');
      await section.getByRole('button', { name: 'Turn on' }).click();
      await expect(section.getByRole('alert')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      const secret = (await section.getByLabel('Setup key').textContent())?.trim() ?? '';
      await section.getByRole('textbox', { name: /6-digit code/u }).fill(totpCode(secret));
      await section.getByRole('button', { name: 'Turn on' }).click();
      await expect(section.getByRole('status')).toHaveText(/^Two-factor sign-in is on/u);
      expect(await seriousViolations(page)).toEqual([]);

      const device = await otherDevice(
        browser,
        await signInAgain(member),
        new URL(baseURL ?? '').origin,
        theme,
      );
      await device.page.goto('/');
      await expect(device.page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
      await device.page.getByRole('button', { name: 'Continue' }).click();
      await expect(device.page.getByRole('alert').filter({ hasText: /6 digits/u })).toBeVisible();
      expect(await seriousViolations(device.page)).toEqual([]);
      expect(device.errors).toEqual([]);
      await device.context.close();
    });
  }
});
