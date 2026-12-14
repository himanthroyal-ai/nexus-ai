/**
 * Builds the code sandbox into public/sandbox (ARCHITECTURE §9, Running code):
 *
 *   index.html          the frame's page: no inline script, so its policy needs no hashes
 *   host.js             lib/sandbox/host.ts, bundled
 *   runner.mjs          lib/sandbox/runner.ts with QuickJS, bundled
 *   pyodide-<version>/  Pyodide's runtime and standard library, copied unchanged (MPL-2.0)
 *
 * public/_headers gives the folder its own strict policy. Everything comes from the installed
 * packages, so it always matches their versions, and git ignores the folder. Runs before
 * `next dev` and `next build`.
 */
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const WEB = path.resolve(import.meta.dirname, '..');

export const SANDBOX_TARGET = path.join(WEB, 'public', 'sandbox');
export const PYODIDE_SOURCE = path.dirname(require.resolve('pyodide/package.json'));
/** The files Pyodide loads for the standard library; no packages are fetched. */
export const PYODIDE_FILES = [
  'pyodide.mjs',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
  'pyodide-lock.json',
] as const;

const INDEX_HTML = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>NEXUS code sandbox</title>
<script src="host.js"></script>
</html>
`;

function pyodideVersion(): string {
  const { version } = require('pyodide/package.json') as { version: string };
  if (!/^[\w.-]+$/.test(version)) throw new Error(`Unexpected Pyodide version ${version}`);
  return version;
}

export interface SandboxBuild {
  readonly pyodideDir: string;
  readonly files: number;
}

/** Replaces the target folder with a fresh build; resolves to what it holds. */
export async function buildSandbox(target: string = SANDBOX_TARGET): Promise<SandboxBuild> {
  const version = pyodideVersion();
  const pyodideDir = `pyodide-${version}/`;
  await rm(target, { recursive: true, force: true });
  await mkdir(path.join(target, pyodideDir), { recursive: true });

  const common = {
    bundle: true,
    minify: true,
    legalComments: 'linked',
    platform: 'browser',
    target: 'es2022',
    absWorkingDir: WEB,
    logLevel: 'warning',
  } as const;
  await build({
    ...common,
    entryPoints: [path.join(WEB, 'lib/sandbox/host.ts')],
    format: 'iife',
    outfile: path.join(target, 'host.js'),
  });
  await build({
    ...common,
    entryPoints: [path.join(WEB, 'lib/sandbox/runner.ts')],
    format: 'esm',
    outfile: path.join(target, 'runner.mjs'),
    define: { PYODIDE_DIR: JSON.stringify(pyodideDir) },
  });
  await writeFile(path.join(target, 'index.html'), INDEX_HTML, 'utf8');

  await Promise.all(
    PYODIDE_FILES.map((name) =>
      copyFile(path.join(PYODIDE_SOURCE, name), path.join(target, pyodideDir, name)),
    ),
  );
  await writeFile(
    path.join(target, pyodideDir, 'NOTICE.txt'),
    `Pyodide ${version}, unmodified, under the Mozilla Public License 2.0.\n` +
      'Source: https://github.com/pyodide/pyodide\n',
    'utf8',
  );
  const files = (await readdir(target, { recursive: true, withFileTypes: true })).filter((entry) =>
    entry.isFile(),
  ).length;
  return { pyodideDir, files };
}

if (import.meta.main) {
  const { pyodideDir, files } = await buildSandbox();
  console.log(`code sandbox: ${String(files)} files in public/sandbox (${pyodideDir})`);
}
