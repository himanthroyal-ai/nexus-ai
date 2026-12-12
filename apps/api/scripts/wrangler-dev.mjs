// Starts `wrangler dev` with the arguments given (used by `pnpm dev` and `pnpm preview:live`).
//
// Workers AI has no local version: even in development it runs on Cloudflare, so Wrangler
// needs a Cloudflare API token. With one, Workers AI is on and uses the account's free daily
// allowance. Without one, or with WORKERS_AI=off, the Worker starts in local mode with Workers
// AI off, instead of failing to start. The token (scripts/cloudflare-token.mjs) is passed to
// Wrangler alone and never printed.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { cloudflareToken } from './cloudflare-token.mjs';

const args = ['dev', ...process.argv.slice(2)];
const env = { ...process.env };
const token = process.env.WORKERS_AI === 'off' ? undefined : cloudflareToken();
if (token) {
  env.CLOUDFLARE_API_TOKEN = token;
  console.log('Workers AI: on, through your Cloudflare account (its free daily allowance).');
} else {
  args.push('--local', '--var', 'WORKERS_AI:off');
  console.log(
    'Workers AI: off. It runs only on Cloudflare: set CLOUDFLARE_API_TOKEN to use it locally.',
  );
}

const require = createRequire(import.meta.url);
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const child = spawn(process.execPath, [wrangler, ...args], { stdio: 'inherit', env });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
