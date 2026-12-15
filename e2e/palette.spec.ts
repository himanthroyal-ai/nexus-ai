import type { APIRequestContext, Page } from '@playwright/test';
import { ConversationSchema, MemoryListSchema } from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';
import { addFiles } from './support/documents';
import type { TestUser } from './support/supabase';

/*
 * The search palette and the shortcuts (Phase 9), against the offline models (`pnpm preview`):
 * Ctrl + K from anywhere finds chats, documents and memories, and opens them.
 */

const expect = baseExpect.configure({ timeout: 20_000 });

const palette = (page: Page) => page.getByRole('dialog', { name: 'Search' });
const box = (page: Page) => palette(page).getByRole('combobox', { name: 'Search' });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message NEXUS' });

/** Goes to a new chat, and waits until the page's scripts run, so the keys work. */
async function newChat(page: Page) {
  await page.goto('/chat');
  await expect(composer(page)).toBeVisible();
}

/** Opens the palette: with the keys, or on a phone with the top bar's button. */
async function openPalette(page: Page, isMobile: boolean) {
  await expect(palette(page)).toHaveCount(0);
  if (isMobile) {
    await page.getByRole('banner').getByRole('button', { name: 'Search' }).click();
  } else {
    await page.keyboard.press('ControlOrMeta+k');
  }
  await expect(box(page)).toBeFocused();
}

/** A chat made through the API. */
async function chat(request: APIRequestContext, user: TestUser, title: string) {
  const response = await request.post('/api/v1/conversations', {
    headers: { authorization: user.bearer },
    data: { title },
  });
  expect(response.status()).toBe(201);
  return ConversationSchema.parse(await response.json());
}

/** Says something to remember in a chat of its own, and waits until it is remembered. */
async function remember(request: APIRequestContext, user: TestUser, content: string) {
  const headers = { authorization: user.bearer };
  const { id } = await chat(request, user, '');
  const answer = await request.post(`/api/v1/conversations/${id}/messages`, {
    headers,
    data: { content: `[[remember]] ${content}`, parentId: null },
  });
  expect(answer.status()).toBe(200);
  await expect
    .poll(async () => {
      const listed = await request.get('/api/v1/memories', { headers });
      return MemoryListSchema.parse(await listed.json()).memories.map((item) => item.content);
    })
    .toContain(content);
}

test.describe('the search palette', () => {
  test('finds a chat, a document and a memory, and opens each', async ({
    memberPage: page,
    member,
    request,
    isMobile,
  }) => {
    const harbour = await chat(request, member, 'Harbour tides');
    await remember(request, member, 'I keep a sailing boat called Puffin');
    await addFiles(page, 'printer-guide.md');

    await newChat(page);
    await openPalette(page, isMobile);
    await box(page).fill('harbour');
    const found = palette(page).getByRole('option', { name: /Harbour tides/ });
    await expect(found).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(palette(page)).toHaveCount(0);
    await expect(page).toHaveURL(`/chat?id=${harbour.id}`);

    await openPalette(page, isMobile);
    await box(page).fill('printer');
    await palette(page)
      .getByRole('option', { name: /printer-guide/ })
      .click();
    const viewer = page.getByRole('dialog', { name: 'printer-guide' });
    await expect(viewer).toBeVisible();
    await expect(page).toHaveURL(/\/knowledge\?document=/u);
    await viewer.getByRole('button', { name: 'Close' }).click();
    await expect(page).toHaveURL('/knowledge');
    await expect(viewer).toHaveCount(0);

    await openPalette(page, isMobile);
    await box(page).fill('puffin');
    await palette(page)
      .getByRole('option', { name: /I keep a sailing boat called Puffin/ })
      .click();
    await expect(page).toHaveURL('/memory?q=puffin');
    await expect(page.getByRole('searchbox', { name: 'Search memories' })).toHaveValue('puffin');
    await expect(page.getByText('I keep a sailing boat called Puffin')).toBeVisible();

    // Pages too, with nothing found said in words.
    await openPalette(page, isMobile);
    await box(page).fill('usage');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/usage');
    await openPalette(page, isMobile);
    await box(page).fill('zebra crossing');
    await expect(palette(page).getByText('Nothing matches “zebra crossing”.')).toBeVisible();
  });

  test('opens from the message box and gives the text back, and lists the shortcuts', async ({
    memberPage: page,
  }) => {
    await newChat(page);
    await composer(page).fill('half a thought');
    await composer(page).press('ControlOrMeta+k');
    await expect(box(page)).toBeFocused();
    // Ctrl + K closes it again, and focus goes back where it was.
    await page.keyboard.press('ControlOrMeta+k');
    await expect(palette(page)).toHaveCount(0);
    await expect(composer(page)).toBeFocused();
    await expect(composer(page)).toHaveValue('half a thought');

    // "?" is typed in the box, and lists the shortcuts elsewhere.
    await composer(page).press('?');
    await expect(composer(page)).toHaveValue('half a thought?');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await composer(page).blur();
    await page.keyboard.press('?');
    const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(shortcuts.getByText('Start a new chat')).toBeVisible();
    // No palette over another dialog.
    await page.keyboard.press('ControlOrMeta+k');
    await expect(palette(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(shortcuts).toHaveCount(0);

    // And from the palette.
    await page.keyboard.press('ControlOrMeta+k');
    await box(page).fill('shortcuts');
    await page.keyboard.press('Enter');
    await expect(shortcuts).toBeVisible();
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the palette has no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      member,
      request,
      isMobile,
    }) => {
      await chat(request, member, 'Harbour tides');
      await useTheme(page, theme);
      await newChat(page);
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));

      await openPalette(page, isMobile);
      await expect(palette(page).getByRole('option', { name: 'Harbour tides' })).toBeVisible();
      expect(await seriousViolations(page, [], '[role="dialog"]')).toEqual([]);
      await box(page).fill('tides');
      await expect(palette(page).getByRole('group', { name: 'Chats' })).toBeVisible();
      expect(await seriousViolations(page, [], '[role="dialog"]')).toEqual([]);

      await box(page).fill('shortcuts');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
      expect(await seriousViolations(page, [], '[role="dialog"]')).toEqual([]);
    });
  }
});
