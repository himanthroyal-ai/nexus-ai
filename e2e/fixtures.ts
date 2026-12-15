import { test as base, expect, type Page } from '@playwright/test';
import { TERMS_VERSION } from '@nexus/shared';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from './support/supabase';

export interface ConsoleGuard {
  /** Accept console errors matching `pattern`, e.g. the 404 of a page a test opens on purpose. */
  allow: (pattern: RegExp) => void;
}

/** Where the browser keeps the Supabase session (apps/web/lib/auth.ts). */
export const AUTH_STORAGE_KEY = 'nexus-auth';

/**
 * Puts `user`'s session in the browser's storage before the app starts, as if they had just
 * signed in. Done once per test, so signing out and reloading stays signed out.
 */
export async function signInAs(page: Page, user: TestUser, origin: string): Promise<void> {
  await page.addInitScript(
    ({ key, value, appOrigin }) => {
      // Init scripts also run in iframes (Turnstile, and the code sandbox, whose origin is
      // opaque though its address is the app's); only seed the app itself.
      if (self.origin !== appOrigin) return;
      if (sessionStorage.getItem('e2e-session-seeded')) return;
      sessionStorage.setItem('e2e-session-seeded', '1');
      localStorage.setItem(key, value);
    },
    { key: AUTH_STORAGE_KEY, value: JSON.stringify(user.session), appOrigin: origin },
  );
}

interface Fixtures {
  consoleGuard: ConsoleGuard;
  /** A fresh user who has signed up but not finished onboarding; deleted after the test. */
  newcomer: TestUser;
  /** A fresh, onboarded user; deleted after the test. */
  member: TestUser;
  /** The page, signed in as `member`. */
  memberPage: Page;
  /** A fresh, onboarded administrator (app_metadata.role); deleted after the test. */
  admin: TestUser;
}

/**
 * Fails any test whose page logs a console error or throws, which includes every
 * Content-Security-Policy violation ("Refused to execute inline script …") and failed
 * resource loads. Each entry names the URL involved so failures are easy to trace.
 */
export const test = base.extend<Fixtures>({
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

  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  newcomer: async ({}, use, testInfo) => {
    const user = await createTestUser(`newcomer-${String(testInfo.workerIndex)}`);
    await use(user);
    await deleteTestUser(user);
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  member: async ({}, use, testInfo) => {
    const user = await createTestUser(`member-${String(testInfo.workerIndex)}`);
    await completeOnboarding(user, TERMS_VERSION);
    await use(user);
    await deleteTestUser(user);
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  admin: async ({}, use, testInfo) => {
    const user = await createTestUser(`admin-${String(testInfo.workerIndex)}`, { admin: true });
    await completeOnboarding(user, TERMS_VERSION);
    await use(user);
    await deleteTestUser(user);
  },

  memberPage: async ({ page, member, baseURL }, use) => {
    await signInAs(page, member, new URL(baseURL ?? '').origin);
    await use(page);
  },
});

export { expect };
