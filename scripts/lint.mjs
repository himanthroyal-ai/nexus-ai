// Lints the repository one workspace package at a time, each in its own process, and then
// the files outside them (end-to-end tests, scripts, config files).
//   node scripts/lint.mjs [ESLint options, such as --fix]
// The type-aware rules keep a TypeScript program in memory for every tsconfig they meet,
// and the shared packages' code is in several of them. One process for the whole repository
// holds them all at once: 2.4 GB of heap in Phase 7, past the 2 GB that Node allows on
// GitHub's runners. A process per package holds one program (1.1 GB at most in Phase 7).
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const eslintPackage = require.resolve('eslint/package.json');
const eslint = join(dirname(eslintPackage), require(eslintPackage).bin.eslint);

const packages = ['apps', 'packages'].flatMap((dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${dir}/${entry.name}`),
);
const runs = [
  ...packages.map((dir) => [dir]),
  ['.', '--ignore-pattern', 'apps/', '--ignore-pattern', 'packages/'],
];

const options = process.argv.slice(2);
let failed = false;
for (const paths of runs) {
  const result = spawnSync(process.execPath, [eslint, ...paths, ...options], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    const why = result.error?.message ?? result.signal ?? `exit code ${result.status}`;
    console.error(`ESLint failed on ${paths[0]} (${why})`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
