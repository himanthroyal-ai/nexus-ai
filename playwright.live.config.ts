import { readFileSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

/**
 * The live check, `pnpm e2e:live`: the production build answering with Groq, the real provider,
 * instead of the offline test model. Run it by hand, never in CI: CI has no key, and each run
 * uses a few of your free Groq requests. `pnpm dev:env` copies your GROQ_API_KEY into
 * apps/api/.dev.vars, which `wrangler dev` reads.
 */

// Its own port, so it can never reuse a server that answers with the offline model.
const PORT = 8788;

function hasGroqKey(): boolean {
  try {
    return /^GROQ_API_KEY=gsk_/m.test(readFileSync('apps/api/.dev.vars', 'utf8'));
  } catch {
    return false;
  }
}

if (!hasGroqKey()) {
  throw new Error(
    'The live check needs your Groq key: set the GROQ_API_KEY environment variable, then run ' +
      '`pnpm dev:env` (see README, "Real answers locally").',
  );
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.live.ts',
  forbidOnly: true,
  // One at a time: the free plan allows 30 requests a minute for each model.
  workers: 1,
  retries: 0,
  reporter: [['list']],
  // A real model takes seconds, not milliseconds.
  timeout: 120_000,
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm --filter @nexus/web build && pnpm --filter @nexus/api preview:live',
    url: `http://localhost:${String(PORT)}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: { NEXT_TELEMETRY_DISABLED: '1', WRANGLER_HIDE_BANNER: 'true' },
  },
});
