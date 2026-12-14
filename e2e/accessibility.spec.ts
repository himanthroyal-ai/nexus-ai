import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, signInAs, test } from './fixtures';
import { addFiles, askDocuments } from './support/documents';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function seriousViolations(page: Page, exclude: string[] = []) {
  // Transitions end first: a button fading in as it is enabled would be measured half faded.
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  for (const selector of exclude) builder = builder.exclude(selector);
  const results = await builder.analyze();
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    }));
}

async function useTheme(page: Page, theme: 'dark' | 'light') {
  await page.addInitScript((value) => {
    localStorage.setItem('nexus-theme', value);
  }, theme);
}

for (const theme of ['dark', 'light'] as const) {
  test(`overview has no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await expect(page.getByRole('status')).toContainText('Operational');

    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`sign-in page has no serious accessibility violations (${theme})`, async ({ page }) => {
    await useTheme(page, theme);
    // Show both provider buttons, as a configured project would.
    await page.route('**/auth/v1/settings', (route) =>
      route.fulfill({ json: { external: { github: true, google: true } } }),
    );
    await page.goto('/sign-in');
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();

    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`onboarding has no serious accessibility violations (${theme})`, async ({
    page,
    newcomer,
    baseURL,
  }) => {
    await useTheme(page, theme);
    await signInAs(page, newcomer, new URL(baseURL ?? '').origin);
    await page.goto('/onboarding');
    await expect(page.getByRole('checkbox', { name: 'I am 18 or older.' })).toBeVisible();

    // Cloudflare's widget is a third-party iframe; our own markup is what is checked here.
    expect(await seriousViolations(page, ['iframe[src*="challenges.cloudflare.com"]'])).toEqual([]);
  });

  test(`the Knowledge page and the viewer have no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    // A ready document, and one with a passage that reads like instructions.
    await addFiles(page, 'handbook.pdf', 'injection/supplier-notes.md');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole('button', { name: 'handbook: show its passages' }).click();
    const viewer = page.getByRole('dialog', { name: 'handbook' });
    await expect(viewer.getByText('Page 1 of 3')).toBeVisible();
    await viewer.getByRole('button', { name: 'Passages' }).click();
    await expect(viewer.getByText('Passage 1')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`an answer with citations has no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await addFiles(page, 'handbook.pdf');
    await askDocuments(page, 'When is the workshop open on weekdays?');
    await page.getByRole('button', { name: 'Source 1: handbook, page 2' }).first().click();
    await expect(page.getByText('Checked against the passage')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test(`a task's steps and an approval card have no serious accessibility violations (${theme})`, async ({
    memberPage: page,
  }) => {
    await useTheme(page, theme);
    await page.goto('/chat');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    const composer = page.getByRole('textbox', { name: 'Message NEXUS' });
    // The offline model calls the tool its marker names (e2e/tasks.spec.ts).
    await composer.fill('What is 12*34? [[tool:calculator {"expression":"12*34"}]]');
    await composer.press('Enter');
    await expect(page.getByRole('button', { name: 'Write a new answer' })).toHaveCount(1);
    await page.locator('summary').getByText('Calculated · checked the answer').click();
    await page.getByText('Calculator', { exact: true }).click();
    await expect(page.getByLabel('Result').first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await composer.fill(
      'Remember that I like green tea. [[tool:save_memory {"content":"Likes green tea"}]]',
    );
    await composer.press('Enter');
    const card = page.getByRole('region', { name: 'Approve this?' });
    await expect(card).toBeVisible();
    // The card shows before its answer ends, its buttons off; they fade in once it has. Measured
    // before that, a fade could start after the wait for transitions (2026-12-15, one run).
    await expect(card.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

for (const path of ['/terms', '/privacy']) {
  test(`${path} has no serious accessibility violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('404 page has no serious accessibility violations', async ({ page, consoleGuard }) => {
  consoleGuard.allow(/status of 404 .*\/missing-page\)$/);
  await page.goto('/missing-page');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});
