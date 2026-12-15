import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';

/*
 * The sidebar's chats, end to end, against the offline scripted model (`pnpm preview` sets
 * CHAT_MODEL=scripted): it names a chat after the first six words of its first message.
 */

/** Answers and titles take a few seconds, longer when many tests run at once. */
const expect = baseExpect.configure({ timeout: 20_000 });

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const ID_ADDRESS = /\/chat\?id=[0-9a-f-]{36}$/;
const NO_CHATS = 'No chats yet. Start one with New chat.';

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });
const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Sidebar' });
/** The desktop sidebar's chats: small screens show them in the navigation drawer. */
const chats = (page: Page) => sidebar(page).getByRole('region', { name: 'Chats' });
const answerTo = (page: Page, text: string) => page.getByText(`You said: “${text}”`);

/** Starts a chat and waits until it is answered and named. */
async function startChat(page: Page, text: string, title = text) {
  await page.goto('/chat');
  await composer(page).fill(text);
  await composer(page).press('Enter');
  await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1);
  await expect(page).toHaveTitle(`${title} · NEXUS AI`);
}

/** Picks an item from a chat's menu in the sidebar. */
async function choose(page: Page, title: string, item: 'Rename' | 'Pin' | 'Delete') {
  await chats(page)
    .getByRole('button', { name: `Options for ${title}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** The server's answer to the next change to a chat. */
const nextSave = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      /\/api\/v1\/conversations\/[0-9a-f-]{36}$/.test(response.url()),
  );

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    }));
}

test.describe('sidebar chats', () => {
  test.beforeEach(({ isMobile }) => {
    test.skip(isMobile, 'Small screens show the chats in the drawer, tested below');
  });

  test('lists a new chat and names it', async ({ memberPage: page }) => {
    await page.goto('/chat');
    await expect(chats(page).getByText(NO_CHATS)).toBeVisible();

    await composer(page).fill('Plan a weekend in Lisbon');
    await composer(page).press('Enter');

    const link = chats(page).getByRole('link', { name: 'Plan a weekend in Lisbon' });
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(chats(page).getByRole('heading', { name: 'Today' })).toBeVisible();

    await sidebar(page)
      .getByRole('link', { name: /^New chat\s*Ctrl/ })
      .click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(link).not.toHaveAttribute('aria-current', 'page');

    await link.click();
    await expect(page).toHaveURL(ID_ADDRESS);
    await expect(answerTo(page, 'Plan a weekend in Lisbon')).toBeVisible();
    await expect(link).toHaveAttribute('aria-current', 'page');
  });

  test('renames, pins and deletes a chat', async ({ memberPage: page }) => {
    await startChat(page, 'Notes for the team meeting');

    // Esc keeps the title.
    await choose(page, 'Notes for the team meeting', 'Rename');
    const field = chats(page).getByRole('textbox', { name: 'Chat title' });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Notes for the team meeting');
    await field.fill('Something else');
    await field.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(
      chats(page).getByRole('link', { name: 'Notes for the team meeting' }),
    ).toBeVisible();

    await choose(page, 'Notes for the team meeting', 'Rename');
    await field.fill('Team meeting');
    const renaming = nextSave(page);
    await field.press('Enter');
    const renamed = chats(page).getByRole('link', { name: 'Team meeting', exact: true });
    await expect(renamed).toBeVisible();
    await expect(page).toHaveTitle('Team meeting · NEXUS AI');
    expect((await renaming).ok()).toBe(true);

    const pinning = nextSave(page);
    await choose(page, 'Team meeting', 'Pin');
    await expect(chats(page).getByRole('heading', { name: 'Pinned' })).toBeVisible();
    expect((await pinning).ok()).toBe(true);

    // Both changes were saved.
    await page.reload();
    await expect(renamed).toBeVisible();
    await expect(chats(page).getByRole('heading', { name: 'Pinned' })).toBeVisible();
    await expect(page).toHaveTitle('Team meeting · NEXUS AI');

    await choose(page, 'Team meeting', 'Delete');
    const dialog = page.getByRole('alertdialog', { name: 'Delete this chat?' });
    await expect(dialog).toContainText('“Team meeting” and all its messages will be deleted.');
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect(renamed).toHaveCount(0);
    // It was open, so a new chat takes its place.
    await expect(page).toHaveURL(/\/chat$/);
    await expect(composer(page)).toBeVisible();
    await page.reload();
    await expect(chats(page).getByText(NO_CHATS)).toBeVisible();
  });

  test('keeps a chat when deleting is cancelled', async ({ memberPage: page }) => {
    await startChat(page, 'Keep this one');

    await choose(page, 'Keep this one', 'Delete');
    const dialog = page.getByRole('alertdialog', { name: 'Delete this chat?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await expect(dialog).toBeHidden();
    await expect(chats(page).getByRole('link', { name: 'Keep this one' })).toBeVisible();
    await page.reload();
    await expect(chats(page).getByRole('link', { name: 'Keep this one' })).toBeVisible();
  });

  test('finds chats by title and by what was said', async ({ memberPage: page }) => {
    await startChat(page, 'Lisbon trip ideas');
    const quantum = 'Explain quantum entanglement in very simple';
    await startChat(page, `${quantum} terms please`, quantum);

    const search = chats(page).getByRole('searchbox', { name: 'Search chats' });
    const results = chats(page).getByRole('link');

    await search.fill('lisbon');
    await expect(chats(page).getByRole('status').filter({ hasText: 'found' })).toHaveText(
      '1 chat found',
    );
    await expect(results).toHaveCount(1);
    await expect(results).toHaveAccessibleName(/^Lisbon trip ideas/);

    // "terms" is only in the messages: the snippet shows where.
    await search.fill('terms');
    const quantumResult = results.filter({ hasText: quantum });
    await expect(quantumResult).toBeVisible();
    await expect(results).toHaveCount(1);
    await expect(quantumResult.locator('mark').first()).toHaveText(/^terms$/i);

    await search.fill('zebra');
    await expect(chats(page).getByText('No chats match “zebra”.')).toBeVisible();
    await expect(results).toHaveCount(0);

    await search.fill('lisbon');
    const lisbonResult = results.filter({ hasText: 'Lisbon trip ideas' });
    await lisbonResult.click();
    await expect(page).toHaveURL(ID_ADDRESS);
    await expect(answerTo(page, 'Lisbon trip ideas')).toBeVisible();
    await expect(lisbonResult).toHaveAttribute('aria-current', 'page');

    // Esc brings the full list back.
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(chats(page).getByRole('heading', { name: 'Today' })).toBeVisible();
    await expect(results).toHaveCount(2);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`has no serious accessibility violations (${theme})`, async ({ memberPage: page }) => {
      await page.addInitScript((value) => {
        localStorage.setItem('nexus-theme', value);
      }, theme);
      await startChat(page, 'Lisbon trip ideas');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
      expect(await seriousViolations(page)).toEqual([]);

      // With a chat's menu open, and the account menu: the page behind stays usable.
      await chats(page).getByRole('button', { name: 'Options for Lisbon trip ideas' }).click();
      await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await page.getByRole('button', { name: 'Account' }).click();
      await expect(page.getByRole('menu')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);

      await chats(page).getByRole('searchbox', { name: 'Search chats' }).fill('lisbon');
      await expect(chats(page).getByRole('status').filter({ hasText: 'found' })).toHaveText(
        '1 chat found',
      );
      expect(await seriousViolations(page)).toEqual([]);
    });
  }
});

test('the drawer lists chats and closes on the way to one', async ({
  memberPage: page,
  isMobile,
}) => {
  test.skip(!isMobile, 'The drawer is for small screens');
  await startChat(page, 'Mobile chat');
  await page.goto('/');

  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await drawer.getByRole('link', { name: 'Mobile chat' }).click();

  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(ID_ADDRESS);
  await expect(answerTo(page, 'Mobile chat')).toBeVisible();
});
