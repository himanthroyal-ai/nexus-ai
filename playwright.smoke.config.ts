import { defineConfig, devices } from '@playwright/test';

/**
 * The smoke tests, `pnpm e2e:smoke`: the live site, read-only (Phase 11). They change nothing:
 * no account, no message, no model call, so they can run after every deploy and cost no quota.
 *   NEXUS_SMOKE_URL         the site (default: the production address)
 *   NEXUS_SMOKE_VERSION     the commit the deploy should be serving (optional)
 *   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
 *                           the hosted project's public settings, as the release build had them
 */
export const SMOKE_URL = (
  process.env.NEXUS_SMOKE_URL ?? 'https://nexus-ai.nexus-ai-assistant.workers.dev'
).replace(/\/+$/, '');

export default defineConfig({
  testDir: './e2e/smoke',
  testMatch: '**/*.smoke.ts',
  forbidOnly: true,
  workers: 2,
  // A fresh deploy can take a few seconds to reach every location.
  retries: 2,
  reporter: [['list']],
  timeout: 60_000,
  use: { baseURL: SMOKE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'] } }],
});
