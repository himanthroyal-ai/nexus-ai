// Live checks of the model providers (`pnpm test:live`): real calls, by hand only, never in CI.
// Each provider runs when it is set up here: Groq and Gemini by their keys and Ollama by its
// address, all in .dev.vars (`pnpm dev:env`), and Workers AI by a Cloudflare API token
// (scripts/cloudflare-token.mjs). The values are read here and never printed.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { cloudflareToken } from './scripts/cloudflare-token.mjs';

/** @returns {Record<string, string>} */
function devVars() {
  const path = new URL('./.dev.vars', import.meta.url);
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .map((line) => /^([A-Z0-9_]+)=(.*)$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]]),
  );
}

const vars = devVars();
const token = process.env.WORKERS_AI === 'off' ? undefined : cloudflareToken();
// Wrangler reads the token from the environment of this process to reach Workers AI.
if (token) process.env.CLOUDFLARE_API_TOKEN = token;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      remoteBindings: Boolean(token),
      miniflare: {
        bindings: {
          ENVIRONMENT: 'development',
          WORKERS_AI: token ? 'on' : 'off',
          GROQ_API_KEY: vars.GROQ_API_KEY ?? '',
          GEMINI_API_KEY: vars.GEMINI_API_KEY ?? '',
          OLLAMA_BASE_URL: vars.OLLAMA_BASE_URL ?? '',
          CHAT_MODEL: '',
        },
      },
    }),
  ],
  test: {
    include: ['test-live/**/*.live.test.ts'],
    // Each check prints what the provider answered, how fast, and the usage it reported.
    reporters: ['verbose'],
    silent: false,
    // One provider call at a time, gently.
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
