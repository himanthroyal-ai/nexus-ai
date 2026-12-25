import { expect, test, type Locator, type Page } from '@playwright/test';
import { useTheme } from '../support/accessibility';
import { CHAT_ID, NOW, fakeApi, fakeSession } from './fake-api';

/*
 * Every screen as it looks, in both themes, at the three layouts UI_DESIGN describes: the full
 * sidebar (desktop), the rail (tablet) and the drawer (phone). The API is answered with fixed
 * data and the clock is fixed, so a picture changes only when the page does. After a change
 * that is meant to look different, regenerate them: `pnpm e2e:visual --update-snapshots`.
 */

const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

interface Screen {
  name: string;
  path: string;
  /** Shown once the screen has loaded its data. */
  ready: (page: Page) => Locator;
  /** Signed out (the sign-in page). */
  signedOut?: true;
}

const heading = (page: Page, name: string | RegExp) =>
  page.getByRole('heading', { level: 1, name });

const SCREENS: Screen[] = [
  {
    name: 'overview',
    path: '/',
    ready: (page) =>
      page.getByRole('banner').getByRole('status').filter({ hasText: 'Operational' }),
  },
  { name: 'new-chat', path: '/chat', ready: (page) => heading(page, /How can I help/u) },
  {
    name: 'chat',
    path: `/chat?id=${CHAT_ID}`,
    ready: (page) => page.getByText('Day 1: Belém and the riverside'),
  },
  {
    name: 'knowledge',
    path: '/knowledge',
    ready: (page) => page.getByText('Release notes').first(),
  },
  {
    name: 'memory',
    path: '/memory',
    ready: (page) => page.getByText('Prefers concise answers with examples'),
  },
  { name: 'usage', path: '/usage', ready: (page) => heading(page, 'Usage') },
  { name: 'settings', path: '/settings', ready: (page) => heading(page, 'Settings') },
  { name: 'admin', path: '/admin', ready: (page) => page.getByText('Agent tasks') },
  {
    name: 'sign-in',
    path: '/sign-in',
    ready: (page) => page.getByRole('button', { name: 'Continue with GitHub' }),
    signedOut: true,
  },
];

/**
 * Measured, not designed: how long the health check took (System status, on the Admin page),
 * covered in every picture.
 */
const measured = (page: Page) => [
  // The whole row, which is as wide whatever the number: a slower computer takes longer.
  page.getByText('Response time', { exact: true }).locator('xpath=..'),
];

/** Requests nothing answers: none may be made. */
let unexpected: string[] = [];
let pageErrors: string[] = [];

async function open(page: Page, screen: Screen, theme: Theme) {
  await page.clock.setFixedTime(NOW);
  await useTheme(page, theme);
  const origin = new URL(test.info().project.use.baseURL ?? '').origin;
  // Anything not from this site, or an API path the fixtures don't know, is recorded and fails.
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin === origin) {
      await route.fallback();
      return;
    }
    unexpected.push(`${route.request().method()} ${route.request().url()}`);
    await route.abort();
  });
  await fakeApi(page, unexpected);
  await page.route('**/auth/v1/settings', (route) =>
    route.fulfill({ json: { external: { github: true, google: true } } }),
  );
  if (screen.signedOut !== true) {
    const { session } = fakeSession();
    await page.addInitScript((value) => {
      if (self.origin !== 'null') localStorage.setItem('nexus-auth', value);
    }, JSON.stringify(session));
  }
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(screen.path);
  await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`, 'u'));
  await expect(screen.ready(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  // Web fonts are in before the picture is taken.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await showWholePage(page);
}

/**
 * Makes the window as tall as the page, so the picture has all of it: the shell scrolls
 * inside its main area, which a full-page screenshot would not show.
 */
async function showWholePage(page: Page) {
  const hidden = await page.evaluate(() =>
    Math.max(
      0,
      ...Array.from(document.querySelectorAll('main, main *'))
        .filter((element) => /^(auto|scroll)$/u.test(getComputedStyle(element).overflowY))
        .map((element) => element.scrollHeight - element.clientHeight),
    ),
  );
  const viewport = page.viewportSize();
  if (hidden === 0 || viewport === null) return;
  await page.setViewportSize({
    width: viewport.width,
    height: Math.min(viewport.height + hidden, 4_000),
  });
}

test.beforeEach(() => {
  unexpected = [];
  pageErrors = [];
});

test.afterEach(() => {
  expect(unexpected, 'requests the fixtures do not answer').toEqual([]);
  expect(pageErrors, 'errors thrown by the page').toEqual([]);
});

for (const theme of THEMES) {
  test.describe(`${theme} theme`, () => {
    for (const screen of SCREENS) {
      test(screen.name, { tag: '@desktop' }, async ({ page }) => {
        await open(page, screen, theme);
        await expect(page).toHaveScreenshot(`${screen.name}-${theme}.png`, {
          mask: measured(page),
        });
      });
    }

    // The rail and its drawer (tablet), and the drawer (phone).
    test('the navigation', { tag: ['@tablet', '@phone'] }, async ({ page }) => {
      const overview = SCREENS[0];
      if (overview === undefined) throw new Error('No overview screen');
      await open(page, overview, theme);
      await expect(page).toHaveScreenshot(`overview-${theme}.png`, { mask: measured(page) });

      await page.getByRole('button', { name: 'Open navigation' }).first().click();
      const drawer = page.getByRole('dialog', { name: 'Navigation' });
      await expect(drawer.getByRole('link', { name: 'Overview' })).toBeVisible();
      await expect(page).toHaveScreenshot(`navigation-${theme}.png`, { mask: measured(page) });
    });

    test('a conversation', { tag: '@phone' }, async ({ page }) => {
      const chat = SCREENS.find((screen) => screen.name === 'chat');
      if (chat === undefined) throw new Error('No chat screen');
      await open(page, chat, theme);
      await expect(page).toHaveScreenshot(`chat-${theme}.png`, { mask: measured(page) });
    });
  });
}
