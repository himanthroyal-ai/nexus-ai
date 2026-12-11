import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests run inside workerd (the real Workers runtime) with the bindings from wrangler.jsonc.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // Fixed, fake settings, so tests never depend on a local .dev.vars or reach a real
        // project. Tests that need a database answer replace fetch.
        bindings: {
          SUPABASE_URL: 'https://project.supabase.test',
          SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
          SUPABASE_SECRET_KEY: 'sb_secret_test',
          TURNSTILE_SECRET_KEY: 'turnstile-secret-test',
          // Answers come from a faked Groq endpoint (test/messages.test.ts).
          GROQ_API_KEY: 'gsk_test_key',
        },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    restoreMocks: true,
    // The first request through the real Worker entry loads its modules inside workerd; with
    // every test file running in parallel that can take several seconds on a busy machine.
    testTimeout: 20_000,
    coverage: {
      // V8 coverage is unavailable inside workerd; the plugin supports Istanbul.
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      reporter: ['text', 'html'],
    },
  },
});
