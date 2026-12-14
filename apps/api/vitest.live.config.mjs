// Live checks of the model and search providers, and of reading real web pages
// (`pnpm test:live`): real calls, by hand only, never in CI. Each provider runs when it is set
// up here: Groq, Gemini, Tavily, Exa and Firecrawl by their keys and Ollama by its address, all
// in .dev.vars (`pnpm dev:env`); Wikipedia and the public pages need nothing; and Workers AI
// runs with a Cloudflare API token (scripts/cloudflare-token.mjs). The document retrieval check
// also needs the local Supabase stack (`pnpm db:start`), whose address and keys are in .dev.vars
// too. The values are read here and never printed.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

/**
 * The fixture corpus's files (packages/eval/datasets/documents and its injection/ folder), in
 * base64 by path: the retrieval check sends them to Storage as the browser would.
 */
function corpusFiles() {
  const root = new URL('../../packages/eval/datasets/documents/', import.meta.url);
  /** @type {Record<string, string>} */
  const files = {};
  for (const folder of ['', 'injection/']) {
    for (const name of readdirSync(new URL(folder, root))) {
      const url = new URL(folder + name, root);
      if (statSync(url).isFile()) files[folder + name] = readFileSync(url).toString('base64');
    }
  }
  return JSON.stringify(files);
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
          TAVILY_API_KEY: vars.TAVILY_API_KEY ?? '',
          EXA_API_KEY: vars.EXA_API_KEY ?? '',
          FIRECRAWL_API_KEY: vars.FIRECRAWL_API_KEY ?? '',
          CHAT_MODEL: '',
          SUPABASE_URL: vars.SUPABASE_URL ?? '',
          SUPABASE_PUBLISHABLE_KEY: vars.SUPABASE_PUBLISHABLE_KEY ?? '',
          SUPABASE_SECRET_KEY: vars.SUPABASE_SECRET_KEY ?? '',
          EVAL_DOCUMENT_FILES: corpusFiles(),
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
    // Indexing the corpus and searching it question by question takes a few minutes.
    hookTimeout: 300_000,
  },
});
