import { defineConfig, devices } from '@playwright/test';

const CI = Boolean(process.env.CI);
const PORT = 8787;
/** The admin page's tests, which switch models off for every user. */
const ADMIN_SPEC = /admin\.spec\.ts$/u;

/**
 * End-to-end tests run against the production build: the static export served by the real
 * Worker under `wrangler dev` (local workerd), exactly as Cloudflare serves it.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  ...(CI ? { workers: 2 } : {}),
  reporter: CI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', testIgnore: ADMIN_SPEC, use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', testIgnore: ADMIN_SPEC, use: { ...devices['Pixel 7'] } },
    // Switching models off applies to everyone: only once every other test has finished.
    {
      name: 'admin',
      testMatch: ADMIN_SPEC,
      dependencies: ['desktop', 'mobile'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm --filter @nexus/web build && pnpm --filter @nexus/api preview',
    url: `http://localhost:${String(PORT)}/api/v1/health`,
    reuseExistingServer: !CI,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: { NEXT_TELEMETRY_DISABLED: '1', WRANGLER_HIDE_BANNER: 'true' },
  },
});
