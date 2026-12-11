import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    }));
}

for (const theme of ['dark', 'light'] as const) {
  test(`overview has no serious accessibility violations (${theme})`, async ({ page }) => {
    await page.addInitScript((value) => {
      localStorage.setItem('nexus-theme', value);
    }, theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await expect(page.getByRole('status')).toContainText('Operational');

    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('404 page has no serious accessibility violations', async ({ page, consoleGuard }) => {
  consoleGuard.allow(/status of 404 .*\/missing-page\)$/);
  await page.goto('/missing-page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});
