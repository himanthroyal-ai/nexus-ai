import { test as base, expect } from '@playwright/test';

export interface ConsoleGuard {
  /** Accept console errors matching `pattern`, e.g. the 404 of a page a test opens on purpose. */
  allow: (pattern: RegExp) => void;
}

/**
 * Fails any test whose page logs a console error or throws, which includes every
 * Content-Security-Policy violation ("Refused to execute inline script …") and failed
 * resource loads. Each entry names the URL involved so failures are easy to trace.
 */
export const test = base.extend<{ consoleGuard: ConsoleGuard }>({
  consoleGuard: [
    async ({ page }, use) => {
      const errors: string[] = [];
      const allowed: RegExp[] = [];
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const { url } = message.location();
        errors.push(url ? `${message.text()} (${url})` : message.text());
      });
      page.on('pageerror', (error) => {
        errors.push(`Uncaught: ${error.message}`);
      });

      await use({
        allow: (pattern) => {
          allowed.push(pattern);
        },
      });

      const unexpected = errors.filter((error) => !allowed.some((pattern) => pattern.test(error)));
      expect(unexpected, 'console errors or CSP violations').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
