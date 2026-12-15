import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests run inside workerd (the real Workers runtime) with the bindings from wrangler.jsonc.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      // Workers AI has no local version: tests use a fake one, and need no Cloudflare login.
      remoteBindings: false,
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
          // As in CI, which has no Cloudflare login; Workers AI tests pass a fake binding.
          WORKERS_AI: 'off',
        },
        // Tests start many answers as one user, so the limiter allows plenty here. Its refusal
        // is tested with a stand-in (test/messages.test.ts).
        ratelimits: {
          TURN_LIMITER: { namespace_id: '4001', simple: { limit: 10_000, period: 60 } },
          SPEECH_LIMITER: { namespace_id: '4002', simple: { limit: 10_000, period: 60 } },
          ACCOUNT_LIMITER: { namespace_id: '4003', simple: { limit: 10_000, period: 60 } },
          MEMORY_LIMITER: { namespace_id: '4004', simple: { limit: 10_000, period: 60 } },
        },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    restoreMocks: true,
    // The first request through the real Worker entry loads its modules inside workerd; with
    // every test file running in parallel that can take several seconds on a busy machine.
    // Files that call the entry load it first, with time of its own (test/helpers/worker.ts).
    testTimeout: 20_000,
    coverage: {
      // V8 coverage is unavailable inside workerd; the plugin supports Istanbul.
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      reporter: ['text', 'html'],
    },
  },
});
