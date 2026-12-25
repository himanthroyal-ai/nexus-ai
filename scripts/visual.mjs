// `pnpm e2e:visual [playwright options]`: the screenshot tests (playwright.visual.config.ts) in
// Playwright's Linux image, so a picture taken here matches one taken in CI. Needs Docker and
// the static export (`pnpm --filter @nexus/web build`); `--update-snapshots` rewrites the
// pictures in e2e/visual/screenshots.
//
// On Linux the repository and its node_modules are used as they are. Elsewhere node_modules
// holds this system's builds (and on Windows, links Linux can't follow), so the few files the
// tests need are copied into the container and installed there, with the downloads kept in a
// Docker volume for next time. Only the pictures and the report are copied back.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const { devDependencies, packageManager } = JSON.parse(
  readFileSync(resolve(ROOT, 'package.json'), 'utf8'),
);
const IMAGE = `mcr.microsoft.com/playwright:v${devDependencies['@playwright/test']}-noble`;
const args = process.argv.slice(2);
const quoted = args.map((arg) => `'${arg.replaceAll("'", `'\\''`)}'`).join(' ');
const test = `npx playwright test -c playwright.visual.config.ts ${quoted}`;

if (!existsSync(resolve(ROOT, 'apps/web/out/index.html'))) {
  console.error('No static export: run `pnpm --filter @nexus/web build` first.');
  process.exit(1);
}

const docker = ['run', '--rm', '--ipc=host', '-e', 'CI'];
let command;
if (process.platform === 'linux') {
  const user = `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`;
  docker.push('--user', user, '-e', 'HOME=/tmp', '-v', `${ROOT}:/work`, '-w', '/work');
  command = test;
} else {
  const pnpm = `npx --yes --prefer-offline ${packageManager.replace(/\+.*$/u, '')}`;
  docker.push('-v', `${ROOT}:/src:ro`, '-v', `${ROOT}/e2e/visual:/out-visual`);
  docker.push('-v', `${ROOT}/playwright-report:/out-report`);
  // Downloads kept for next time, so a run needs the network only when something changed.
  docker.push('-v', 'nexus-visual-pnpm-store:/pnpm-store', '-v', 'nexus-visual-npm:/root/.npm');
  docker.push('-w', '/work');
  const files = [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    // The patches pnpm applies on install (Phase 12's `patches/zod@4.6.7.patch`).
    'patches',
    'playwright.visual.config.ts',
    'e2e',
    'packages/shared',
    'apps/web/out',
    // Every workspace's manifest, so the lockfile is checked as a whole.
    'apps/*/package.json',
    'packages/*/package.json',
    'spikes/*/package.json',
  ];
  command = [
    'set -e',
    `cd /src && tar --exclude=node_modules -cf - ${files.join(' ')} | tar -C /work -xf -`,
    'cd /work',
    // The lockfile passed pnpm's release-age check when it was installed here; checking it
    // again inside this throwaway copy would only fetch every package's dates once more.
    `${pnpm} install --frozen-lockfile --prefer-offline --ignore-scripts --filter 'nexus-ai...' ` +
      '--config.minimum-release-age=0 ' +
      '--store-dir /pnpm-store --reporter=append-only > /tmp/install.log ' +
      '|| { cat /tmp/install.log; exit 1; }',
    'status=0',
    `${test} || status=$?`,
    // Pictures (new ones, and the actual and expected of a failure) and the report go back.
    'rm -rf /out-visual/screenshots && cp -r e2e/visual/screenshots /out-visual/screenshots',
    'rm -rf /out-report/visual && cp -r playwright-report/visual /out-report/visual || true',
    'rm -rf /out-visual/test-results && cp -r test-results /out-visual/test-results || true',
    'exit $status',
  ].join('\n');
}

const result = spawnSync('docker', [...docker, IMAGE, 'bash', '-c', command], {
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
