import { expect, test } from './fixtures';

test.describe('app shell', () => {
  test('renders the overview with a live API status', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle('Overview · NEXUS AI');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Welcome to NEXUS AI' }),
    ).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Operational');

    const panel = page.getByRole('region', { name: 'System status' });
    await expect(panel).toContainText('test'); // environment reported by the API
    await expect(panel).toContainText(/\d+ ms/);
  });

  test('re-checks the API on demand', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('status')).toContainText('Operational');

    const healthCall = page.waitForResponse('**/api/v1/health');
    await page.getByRole('button', { name: 'Check again' }).click();
    expect((await healthCall).status()).toBe(200);
    await expect(page.getByRole('status')).toContainText('Operational');
  });

  test('switches theme and remembers it after a reload', async ({ page }) => {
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

  test('collapses and expands the sidebar, keeping focus on the toggle', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'The sidebar is a drawer on small screens');
    await page.goto('/');
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar).toBeVisible();

    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(sidebar).toBeHidden();
    const expand = page.getByRole('button', { name: 'Expand sidebar' });
    await expect(expand).toBeFocused();

    await expand.click();
    await expect(sidebar).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeFocused();

    await page.keyboard.press('ControlOrMeta+b');
    await expect(sidebar).toBeHidden();
  });

  test('opens and closes the navigation drawer on small screens', async ({ page, isMobile }) => {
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

  test('offers a skip link to the main content', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Keyboard navigation');
    await page.goto('/');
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

    await page.getByRole('link', { name: 'Back to NEXUS AI' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome to NEXUS AI' })).toBeVisible();
  });
});
