import type { APIRequestContext, Page } from '@playwright/test';
import { MeResponseSchema, type MeResponse } from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';
import type { TestUser } from './support/supabase';

/*
 * Settings, end to end (Phase 9), against the offline models (`pnpm preview`): what is saved
 * here is what the API returns afterwards, and the `[[system]]` marker makes the offline model
 * repeat its system prompt, so a test sees the settings reached the model.
 */

const expect = baseExpect.configure({ timeout: 15_000 });

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
const section = (page: Page, name: string) => page.getByRole('region', { name });

async function account(request: APIRequestContext, user: TestUser): Promise<MeResponse> {
  const response = await request.get('/api/v1/me', { headers: { authorization: user.bearer } });
  expect(response.status()).toBe(200);
  return MeResponseSchema.parse(await response.json());
}

test.describe('settings', () => {
  test('opens from the account menu, and saves the profile', async ({
    memberPage: page,
    member,
    request,
  }) => {
    await page.goto('/chat');
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    const profile = section(page, 'Profile');
    await profile.getByRole('textbox', { name: 'Name' }).fill('  Ada Lovelace  ');
    await profile.getByRole('combobox', { name: 'Time zone' }).selectOption('Asia/Kolkata');
    await profile.getByRole('button', { name: 'Save profile' }).click();
    await expect(profile.getByRole('status')).toHaveText('Saved.');
    await expect(profile.getByRole('button', { name: 'Save profile' })).toBeDisabled();

    expect((await account(request, member)).profile).toMatchObject({
      displayName: 'Ada Lovelace',
      timezone: 'Asia/Kolkata',
    });

    // The account menu shows the new name, and a reload shows what was saved.
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(page.getByRole('menu')).toContainText('Ada Lovelace');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(profile.getByRole('textbox', { name: 'Name' })).toHaveValue('Ada Lovelace');
    await expect(profile.getByRole('combobox', { name: 'Time zone' })).toHaveValue('Asia/Kolkata');
  });

  test('a chosen language, answer length and instructions reach the model', async ({
    memberPage: page,
    member,
    request,
  }) => {
    await page.goto('/settings');
    const personal = section(page, 'Personalization');
    await expect(personal.getByRole('combobox', { name: 'Answer language' })).toHaveValue('und');

    await personal
      .getByRole('textbox', { name: 'Custom instructions' })
      .fill('Call me Captain. Use metric units.');
    await personal.getByRole('button', { name: 'Save instructions' }).click();
    await expect(personal.getByRole('status')).toHaveText('Instructions saved.');

    await personal.getByRole('radio', { name: /^Concise/u }).check();
    await expect(personal.getByRole('status')).toHaveText('Answers will be concise.');

    await personal.getByRole('combobox', { name: 'Answer language' }).selectOption('ta');
    await expect(personal.getByRole('status')).toHaveText('Answer language saved.');

    expect((await account(request, member)).preferences).toMatchObject({
      customInstructions: 'Call me Captain. Use metric units.',
      responseStyle: 'concise',
      preferredLanguage: 'ta',
    });

    await page.goto('/chat');
    await composer(page).fill('What do you know about how I like answers? [[system]]');
    await composer(page).press('Enter');
    await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1);
    const answer = page.getByRole('main');
    await expect(answer).toContainText('Reply in Tamil, even when the user writes in another');
    await expect(answer).toContainText('Keep answers short');
    await expect(answer).toContainText('Call me Captain. Use metric units.');

    // "Match my message" goes back to the language of each message.
    await page.goto('/settings');
    await personal.getByRole('combobox', { name: 'Answer language' }).selectOption('und');
    await expect(personal.getByRole('status')).toHaveText('Answer language saved.');
    expect((await account(request, member)).preferences.preferredLanguage).toBe('und');
  });

  test('chooses the default model, which new chats start with', async ({
    memberPage: page,
    member,
    request,
  }) => {
    await page.goto('/settings');
    const models = section(page, 'Models');
    const select = models.getByRole('combobox', { name: 'Default model for new chats' });
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue('auto');
    await select.selectOption('scripted:scripted-fast');
    await expect(models.getByRole('status')).toHaveText('Default model saved.');
    expect((await account(request, member)).preferences.defaultModel).toBe(
      'scripted:scripted-fast',
    );

    // No offline model may train on chats, so the opt-in says it changes nothing yet.
    const privacy = section(page, 'Privacy & data');
    await expect(privacy).toContainText('No model of this kind is set up right now');
    await privacy
      .getByRole('switch', { name: 'Let providers that may train on my chats answer' })
      .click();
    await expect(privacy.getByRole('status')).toHaveText(
      'Providers that may train on your chats can now answer.',
    );
    expect((await account(request, member)).preferences.allowTrainingProviders).toBe(true);

    // A new chat starts on it: the model menu has it chosen, not Auto.
    await page.goto('/chat');
    await page.getByRole('button', { name: /^Model: /u }).click();
    await expect(page.getByRole('menuitemradio', { name: /^Scripted fast/u })).toBeChecked();
    await expect(page.getByRole('menuitemradio', { name: /^Auto/u })).not.toBeChecked();
  });

  test('the sidebar links to Settings, and the section links jump to their parts', async ({
    memberPage: page,
    isMobile,
  }) => {
    await page.goto('/chat');
    // Small screens keep the sidebar in the navigation drawer.
    if (isMobile) await page.getByRole('button', { name: 'Open navigation' }).click();
    const sidebar = isMobile ? page.getByRole('dialog', { name: 'Navigation' }) : page;
    await sidebar.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/u);
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('link', { name: 'Privacy & data' })
      .click();
    await expect(page).toHaveURL(/\/settings#privacy$/u);
    await expect(page.getByRole('heading', { name: 'Privacy & data' })).toBeInViewport();
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the Settings page has no serious accessibility violations (${theme})`, async ({
      memberPage: page,
    }) => {
      await useTheme(page, theme);
      await page.goto('/settings');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      await expect(
        section(page, 'Models').getByRole('combobox', { name: 'Default model for new chats' }),
      ).toBeEnabled();
      expect(await seriousViolations(page)).toEqual([]);
    });
  }
});
