/**
 * The licenses of every package that ships (SECURITY §13): what the pages and the Worker are
 * built from, as `pnpm -r licenses list --prod` reports them. Each must be permissive, or one
 * of the exceptions below with its reason; anything else, copyleft or unknown, fails the check.
 *
 *   node scripts/licenses.mjs
 */
import { execSync } from 'node:child_process';

/**
 * Licenses that ask for no more than a notice. MPL-2.0 is copyleft per file: it binds only
 * changes to its own files, and the one package under it (Pyodide) ships unchanged.
 */
export const PERMISSIVE = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC-BY-4.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MPL-2.0',
  'OFL-1.1',
  'Python-2.0',
  'Unlicense',
  'Zlib',
]);

/** Packages allowed despite their license, each with why. */
export const EXCEPTIONS = [
  {
    name: /^@img\/sharp-/u,
    why:
      "Next's image optimizer's native binary (LGPL-3.0 libvips): never used, as the pages are " +
      'a static export with unoptimized images; its install script is blocked ' +
      '(pnpm-workspace.yaml allowBuilds), and nothing of it is in the build output.',
  },
];

/**
 * Whether an SPDX expression can be met with permissive licenses: one choice of an `OR`, every
 * part of an `AND`. Parentheses group; anything unreadable is not.
 */
export function isPermissive(expression) {
  const tokens = expression
    .replace(/[()]/gu, (bracket) => ` ${bracket} `)
    .trim()
    .split(/\s+/u);
  let at = 0;
  const any = () => {
    let ok = all();
    while (tokens[at] === 'OR') {
      at += 1;
      ok = all() || ok;
    }
    return ok;
  };
  const all = () => {
    let ok = one();
    while (tokens[at] === 'AND') {
      at += 1;
      ok = one() && ok;
    }
    return ok;
  };
  const one = () => {
    const token = tokens[at];
    at += 1;
    if (token === '(') {
      const ok = any();
      if (tokens[at] !== ')') throw new Error(`Unreadable license: ${expression}`);
      at += 1;
      return ok;
    }
    return token !== undefined && PERMISSIVE.has(token);
  };
  try {
    const ok = any();
    return at === tokens.length && ok;
  } catch {
    return false;
  }
}

/** The packages whose license fails the check, from `pnpm licenses list --json`'s output. */
export function licenseProblems(listing) {
  const problems = [];
  for (const [license, packages] of Object.entries(listing)) {
    for (const { name, versions } of packages) {
      if (isPermissive(license)) continue;
      if (EXCEPTIONS.some((exception) => exception.name.test(name))) continue;
      problems.push(`${name}@${versions.join(', ')}: ${license}`);
    }
  }
  return problems.sort();
}

if (import.meta.main) {
  // A fixed command, through the shell, which finds pnpm on every platform (pnpm.cmd on Windows).
  const output = execSync('pnpm -r licenses list --prod --json', {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const listing = JSON.parse(output);
  const count = Object.values(listing).reduce((total, packages) => total + packages.length, 0);
  if (count === 0) throw new Error('No packages listed: the check would pass by reading nothing');
  const problems = licenseProblems(listing);
  if (problems.length > 0) {
    console.error(`Licenses that aren't permissive, in what ships:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`Checked the licenses of ${String(count)} packages that ship: all permissive`);
}
