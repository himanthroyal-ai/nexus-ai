// Writes the local, git-ignored settings files from the running local Supabase stack:
//   apps/api/.dev.vars   the Worker's settings for `wrangler dev` (includes the local secret key)
//   apps/web/.env.local  the public settings built into the UI by `next dev` / `next build`
// Run `pnpm db:start` first. The values are local-only defaults and are never printed.
// Turnstile uses Cloudflare's published test keys, which always pass; production refuses them.
// The AI keys come from your GROQ_API_KEY and GEMINI_API_KEY environment variables, and
// Ollama's address from OLLAMA_BASE_URL; with none of them, the chat uses the offline test model.
// The web search keys come from TAVILY_API_KEY, EXA_API_KEY and FIRECRAWL_API_KEY; without
// them, searches use Wikipedia alone.
import { execFileSync, execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';
const TURNSTILE_TEST_SECRET_KEY = '1x0000000000000000000000000000000AA';

const root = fileURLToPath(new URL('..', import.meta.url));

let output;
try {
  // One constant command string: pnpm is a shell shim on Windows.
  output = execSync('pnpm exec supabase status -o env', {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
} catch {
  console.error('The local Supabase stack is not running. Start it with `pnpm db:start`.');
  process.exit(1);
}

const status = Object.fromEntries(
  output
    .split(/\r?\n/)
    .map((line) => /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => [match[1], match[2]]),
);

for (const name of ['API_URL', 'PUBLISHABLE_KEY', 'SECRET_KEY']) {
  if (!status[name]) {
    console.error(`\`supabase status\` did not report ${name}; is the stack fully started?`);
    process.exit(1);
  }
}

/**
 * A setting from the environment: an API key, or Ollama's address. On Windows, a variable set
 * after this terminal opened is only in the registry, so look there too. Only a value of the
 * expected shape is used.
 */
function fromEnvironment(name, shape, description) {
  let key = process.env[name]?.trim();
  if (!key && process.platform === 'win32') {
    try {
      const registry = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      key = new RegExp(`${name}\\s+REG_(?:EXPAND_)?SZ\\s+(\\S+)`).exec(registry)?.[1];
    } catch {
      // Not set.
    }
  }
  if (!key) return undefined;
  if (!shape.test(key)) {
    console.warn(`${name} does not look like ${description}, so it was not used.`);
    return undefined;
  }
  return key;
}

const groqKey = fromEnvironment('GROQ_API_KEY', /^gsk_[A-Za-z0-9]{20,}$/, 'a Groq key (gsk_…)');
const geminiKey = fromEnvironment(
  'GEMINI_API_KEY',
  /^AIza[A-Za-z0-9_-]{30,}$/,
  'a Gemini key (AIza…)',
);
// Not a secret, and only ever this computer: the Worker refuses Ollama outside development.
const ollamaUrl = fromEnvironment(
  'OLLAMA_BASE_URL',
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/v1\/?$/,
  'an Ollama address on this computer (http://localhost:11434/v1)',
);
const tavilyKey = fromEnvironment(
  'TAVILY_API_KEY',
  /^tvly-[A-Za-z0-9_-]{16,}$/,
  'a Tavily key (tvly-…)',
);
const exaKey = fromEnvironment('EXA_API_KEY', /^[A-Za-z0-9_-]{20,}$/, 'an Exa key');
const firecrawlKey = fromEnvironment(
  'FIRECRAWL_API_KEY',
  /^fc-[A-Za-z0-9_-]{16,}$/,
  'a Firecrawl key (fc-…)',
);

const header =
  '# Written by `pnpm dev:env` from the local Supabase stack. Local only; git-ignored.\n';

writeFileSync(
  `${root}apps/api/.dev.vars`,
  header +
    `SUPABASE_URL=${status.API_URL}\n` +
    `SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}\n` +
    `SUPABASE_SECRET_KEY=${status.SECRET_KEY}\n` +
    `TURNSTILE_SECRET_KEY=${TURNSTILE_TEST_SECRET_KEY}\n` +
    (groqKey ? `GROQ_API_KEY=${groqKey}\n` : '') +
    (geminiKey ? `GEMINI_API_KEY=${geminiKey}\n` : '') +
    (ollamaUrl ? `OLLAMA_BASE_URL=${ollamaUrl}\n` : '') +
    (tavilyKey ? `TAVILY_API_KEY=${tavilyKey}\n` : '') +
    (exaKey ? `EXA_API_KEY=${exaKey}\n` : '') +
    (firecrawlKey ? `FIRECRAWL_API_KEY=${firecrawlKey}\n` : '') +
    (groqKey || geminiKey || ollamaUrl ? '' : 'CHAT_MODEL=scripted\n'),
);

writeFileSync(
  `${root}apps/web/.env.local`,
  header +
    `NEXT_PUBLIC_SUPABASE_URL=${status.API_URL}\n` +
    `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}\n` +
    `NEXT_PUBLIC_TURNSTILE_SITE_KEY=${TURNSTILE_TEST_SITE_KEY}\n`,
);

console.log('Wrote apps/api/.dev.vars and apps/web/.env.local (values not shown).');
const copied = [groqKey && 'Groq', geminiKey && 'Gemini', ollamaUrl && 'Ollama'].filter(Boolean);
console.log(
  copied.length > 0
    ? `AI providers set up: ${copied.join(', ')}. Workers AI joins when CLOUDFLARE_API_TOKEN is set.`
    : 'Chat model: the offline test model. Set GROQ_API_KEY and run `pnpm dev:env` again to use Groq.',
);
const searchCopied = [tavilyKey && 'Tavily', exaKey && 'Exa', firecrawlKey && 'Firecrawl'].filter(
  Boolean,
);
console.log(
  searchCopied.length > 0
    ? `Web search set up: ${[...searchCopied, 'Wikipedia'].join(', ')}.`
    : 'Web search: Wikipedia only. Set TAVILY_API_KEY, EXA_API_KEY or FIRECRAWL_API_KEY for more.',
);
