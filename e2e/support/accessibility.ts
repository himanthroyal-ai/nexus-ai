import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/** The WCAG 2.2 A and AA rules the accessibility checks run. */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Serious and critical issues axe finds on the page, once its transitions have ended; only
 * within `include` when given (an open modal dialog, whose page behind is inert and dimmed).
 */
export async function seriousViolations(page: Page, exclude: string[] = [], include?: string) {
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
  if (include !== undefined) builder = builder.include(include);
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

/** Starts the page in a theme. */
export async function useTheme(page: Page, theme: 'dark' | 'light') {
  await page.addInitScript((value) => {
    // Not in the code sandbox's frame, which has no origin and no storage.
    if (self.origin !== 'null') localStorage.setItem('nexus-theme', value);
  }, theme);
}
