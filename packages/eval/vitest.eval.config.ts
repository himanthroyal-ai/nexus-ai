import { defineConfig } from 'vitest/config';

// The evaluation runs (`pnpm --filter @nexus/eval eval:memory`): real model calls, by hand only.
export default defineConfig({
  test: {
    include: ['eval/**/*.eval.ts'],
    reporters: ['verbose'],
    silent: false,
    fileParallelism: false,
    // The free plans allow a few calls a minute, so a run takes several minutes.
    testTimeout: 30 * 60_000,
  },
});
