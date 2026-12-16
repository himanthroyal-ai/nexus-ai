import { expect, test } from './fixtures';
import { seriousViolations, useTheme } from './support/accessibility';

test.describe('app shell (signed in)', () => {
  test('renders the overview with a live API status', async ({ memberPage: page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle('Overview · NEXUS AI');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Welcome to NEXUS AI' }),
    ).toBeVisible();
    await expect(page.getByRole('banner').getByRole('status')).toContainText('Operational');

    const panel = page.getByRole('region', { name: 'System status' });
    await expect(panel).toContainText('test'); // environment reported by the API
    await expect(panel).toContainText(/\d+ ms/);
  });

  test('re-checks the API on demand', async ({ memberPage: page }) => {
    await page.goto('/');
    await expect(page.getByRole('banner').getByRole('status')).toContainText('Operational');

    const healthCall = page.waitForResponse('**/api/v1/health');
    await page.getByRole('button', { name: 'Check again' }).click();
    expect((await healthCall).status()).toBe(200);
    await expect(page.getByRole('banner').getByRole('status')).toContainText('Operational');
  });

  test('switches theme and remembers it after a reload', async ({ memberPage: page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await expect(html).toHaveClass(/\bdark\b/);

    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(html).toHaveClass(/\blight\b/);
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();

    await page.reload();
    await expect(html).toHaveClass(/\blight\b/);
    await expect(html).not.toHaveClass(/\bdark\b/);
  });

  test('collapses the sidebar to a rail and expands it, keeping focus on the toggle', async ({
    memberPage: page,
    isMobile,
  }) => {
    test.skip(isMobile, 'The sidebar is a drawer on small screens');
    await page.goto('/');
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    const chats = sidebar.getByRole('region', { name: 'Chats' });
    await expect(chats).toBeVisible();
    expect((await sidebar.boundingBox())?.width).toBe(256);

    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    // A 64 px rail of named icons: the chats wait in the full sidebar.
    await expect(chats).toBeHidden();
    await expect(sidebar).toBeVisible();
    expect((await sidebar.boundingBox())?.width).toBe(64);
    await expect(sidebar.getByRole('link', { name: 'Usage', exact: true })).toBeVisible();
    const expand = page.getByRole('button', { name: 'Expand sidebar' });
    await expect(expand).toBeFocused();

    await expand.click();
    await expect(chats).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeFocused();

    await page.keyboard.press('ControlOrMeta+b');
    await expect(chats).toBeHidden();
    await expect(expand).toBeVisible();
  });

  test('is a rail between 768 and 1279 px, opening the full sidebar as a drawer', async ({
    memberPage: page,
    isMobile,
  }) => {
    test.skip(isMobile, 'A tablet-sized window');
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/memory');
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getByRole('link', { name: 'Memory', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect((await sidebar.boundingBox())?.width).toBe(64);
    await expect(sidebar.getByRole('region', { name: 'Chats' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeHidden();
    expect(await seriousViolations(page)).toEqual([]);

    const open = sidebar.getByRole('button', { name: 'Open navigation' });
    await open.click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer.getByRole('region', { name: 'Chats' })).toBeVisible();
    // Behind the open drawer, out of the accessibility tree.
    await expect(page.locator('aside button[aria-label="Open navigation"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();

    // Ctrl+B opens the drawer here, and following a link closes it.
    await page.keyboard.press('ControlOrMeta+b');
    await drawer.getByRole('link', { name: 'Usage', exact: true }).click();
    await expect(page).toHaveURL(/\/usage$/u);
    await expect(drawer).toBeHidden();

    // Grown to the full layout, the column is back, and the rail's buttons go.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(sidebar.getByRole('region', { name: 'Chats' })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Open navigation' })).toBeHidden();
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the rail and its drawer have no serious accessibility violations (${theme})`, async ({
      memberPage: page,
      isMobile,
    }) => {
      test.skip(isMobile, 'A tablet-sized window');
      await useTheme(page, theme);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.goto('/');
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
      const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
      await expect(sidebar.getByRole('link', { name: 'Overview', exact: true })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);

      await sidebar.getByRole('button', { name: 'Open navigation' }).click();
      await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
      expect(await seriousViolations(page, [], '[role="dialog"]')).toEqual([]);
    });
  }

  test('opens and closes the navigation drawer on small screens', async ({
    memberPage: page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Desktop shows the sidebar column instead');
    await page.goto('/');

    await page.getByRole('button', { name: 'Open navigation' }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });

  test('offers a skip link to the main content', async ({ memberPage: page, isMobile }) => {
    test.skip(isMobile, 'Keyboard navigation');
    await page.goto('/');
    // The shell appears once the account has loaded.
    await expect(page.getByRole('heading', { name: 'Welcome to NEXUS AI' })).toBeVisible();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await skip.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });
});

test.describe('not found', () => {
  test('serves the 404 page with a 404 status', async ({ page, consoleGuard }) => {
    consoleGuard.allow(/status of 404 .*\/this\/does\/not\/exist\)$/);
    const response = await page.goto('/this/does/not/exist');
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();

    // Signed out, the way home leads to the sign-in page.
    await page.getByRole('link', { name: 'Back to NEXUS AI' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in to NEXUS AI' })).toBeVisible();
  });
});

test.describe('only the areas inside scroll', () => {
  // Brave showed it on the live site (2026-12-16): with a conversation scrolled up, the hidden
  // "You said:" and "NEXUS said:" labels of the messages below the window made the page itself
  // taller, so the wheel moved the whole app up and left an empty space under it.
  test('a long conversation scrolled up leaves the page the height of the window', async ({
    memberPage: page,
  }) => {
    await page.goto('/chat');
    const box = page.getByRole('textbox', { name: 'Message NEXUS' });
    for (const text of ['One.', 'Two.', 'Three.', 'Four.', 'Five.']) {
      await box.fill(text);
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'NEXUS said:' })).toHaveCount(
        ['One.', 'Two.', 'Three.', 'Four.', 'Five.'].indexOf(text) + 1,
      );
    }
    const list = page.locator('#main div.overflow-y-auto').first();
    const page_ = () =>
      page.evaluate(() => ({
        height: document.documentElement.scrollHeight,
        window: innerHeight,
        scrolled: scrollY,
      }));
    for (const top of [0, 200]) {
      await list.evaluate((element, to) => {
        element.scrollTop = to;
      }, top);
      const { height, window } = await page_();
      expect(height, `page height with the list at ${String(top)}`).toBeLessThanOrEqual(window);
    }
    // The wheel over the list moves the list, never the page.
    const area = await list.boundingBox();
    if (!area) throw new Error('The message list has no box');
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await page.mouse.wheel(0, 2_000);
    await expect.poll(async () => (await page_()).scrolled).toBe(0);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(200);
  });
});
