import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests run inside workerd (the real Workers runtime) with the bindings from wrangler.jsonc.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: {
    include: ['test/**/*.test.ts'],
    restoreMocks: true,
    coverage: {
      // V8 coverage is unavailable inside workerd; the plugin supports Istanbul.
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      reporter: ['text', 'html'],
    },
  },
});
