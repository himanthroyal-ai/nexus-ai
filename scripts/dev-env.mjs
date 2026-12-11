// Writes the local, git-ignored settings files from the running local Supabase stack:
//   apps/api/.dev.vars   the Worker's settings for `wrangler dev` (includes the local secret key)
//   apps/web/.env.local  the public settings built into the UI by `next dev` / `next build`
// Run `pnpm db:start` first. The values are local-only defaults and are never printed.
// Turnstile uses Cloudflare's published test keys, which always pass; production refuses them.
// The Groq key comes from your GROQ_API_KEY environment variable; without one, the chat uses
// the offline test model.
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
 * The Groq key from the environment. On Windows, a variable set after this terminal opened is
 * only in the registry, so look there too. Only a well-formed key is used.
 */
function groqApiKey() {
  let key = process.env.GROQ_API_KEY?.trim();
  if (!key && process.platform === 'win32') {
    try {
      const registry = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'GROQ_API_KEY'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      key = /GROQ_API_KEY\s+REG_(?:EXPAND_)?SZ\s+(\S+)/.exec(registry)?.[1];
    } catch {
      // Not set.
    }
  }
  if (!key) return undefined;
  if (!/^gsk_[A-Za-z0-9]{20,}$/.test(key)) {
    console.warn('GROQ_API_KEY does not look like a Groq key (gsk_…), so it was not used.');
    return undefined;
  }
  return key;
}

const groqKey = groqApiKey();

const header =
  '# Written by `pnpm dev:env` from the local Supabase stack. Local only; git-ignored.\n';

writeFileSync(
  `${root}apps/api/.dev.vars`,
  header +
    `SUPABASE_URL=${status.API_URL}\n` +
    `SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}\n` +
    `SUPABASE_SECRET_KEY=${status.SECRET_KEY}\n` +
    `TURNSTILE_SECRET_KEY=${TURNSTILE_TEST_SECRET_KEY}\n` +
    (groqKey ? `GROQ_API_KEY=${groqKey}\n` : 'CHAT_MODEL=scripted\n'),
);

writeFileSync(
  `${root}apps/web/.env.local`,
  header +
    `NEXT_PUBLIC_SUPABASE_URL=${status.API_URL}\n` +
    `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}\n` +
    `NEXT_PUBLIC_TURNSTILE_SITE_KEY=${TURNSTILE_TEST_SITE_KEY}\n`,
);

console.log('Wrote apps/api/.dev.vars and apps/web/.env.local (values not shown).');
console.log(
  groqKey
    ? 'Chat model: Groq (key copied from GROQ_API_KEY).'
    : 'Chat model: the offline test model. Set GROQ_API_KEY and run `pnpm dev:env` again to use Groq.',
);
