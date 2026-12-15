import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

/**
 * Screenshot tests: every screen, in both themes, compared with the pictures in
 * e2e/visual/screenshots. Fonts and anti-aliasing differ between systems, so they run only in
 * Playwright's Linux image, the same here and in CI: `pnpm e2e:visual` (scripts/visual.mjs).
 * They need the static export, `pnpm --filter @nexus/web build`, and nothing else: no
 * database, no Worker, no model. The tests answer every API request with fixed data.
 */
export default defineConfig({
  testDir: './e2e/visual',
  testMatch: /\.visual\.ts$/u,
  snapshotPathTemplate: '{testDir}/screenshots/{projectName}/{arg}{ext}',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: 4,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/visual' }]],
  expect: {
    toHaveScreenshot: { maxDiffPixels: 0, threshold: 0.03, animations: 'disabled', caret: 'hide' },
  },
  use: {
    baseURL: `http://127.0.0.1:${String(PORT)}`,
    trace: 'retain-on-failure',
    locale: 'en-US',
    timezoneId: 'UTC',
  },
  // Each layout takes the pictures tagged for it.
  projects: [
    {
      name: 'desktop',
      grep: /@desktop/u,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'tablet',
      grep: /@tablet/u,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 } },
    },
    { name: 'phone', grep: /@phone/u, use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `node e2e/visual/serve.mjs apps/web/out ${String(PORT)}`,
    url: `http://127.0.0.1:${String(PORT)}/healthz`,
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
