/**
 * Runs after `next build` (see package.json "build"), with Node's built-in TypeScript support:
 *   node scripts/postbuild.ts out
 *
 * 1. Stops if the output contains a secret (see leak-guard.ts).
 * 2. Moves segment-prefetch files to the flat names the client requests (Windows workaround,
 *    see segments.ts).
 * 3. Adds a per-page Content-Security-Policy to every exported HTML file (see csp.ts), except
 *    the code sandbox's frame, which has a stricter policy of its own (public/_headers).
 *
 * Settings come from the same .env files `next build` read, loaded the same way.
 */
import { mkdir, readdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nextEnv from '@next/env';
import { injectCsp, inlineScriptHashes, type CspSettings } from './csp.ts';
import { findLeaks, suspiciousPublicNames } from './leak-guard.ts';
import { flattenedSegmentPath } from './segments.ts';

export interface PostbuildResult {
  /** Segment-prefetch files moved to their flat names (always 0 outside Windows). */
  movedSegments: number;
  /** Every HTML page that received a policy, with the number of inline scripts it allows. */
  pages: { file: string; scriptHashes: number }[];
  /** Output files checked for secrets. */
  scannedFiles: number;
}

export interface PostbuildOptions {
  csp?: CspSettings;
  /** The environment the build ran with; secret-looking values must not appear in the output. */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Files that can carry inlined settings: pages, scripts, RSC payloads, styles, data. */
const TEXT_FILE = /\.(html|js|mjs|txt|json|css|map|xml|webmanifest)$/i;

async function checkForSecrets(
  outDir: string,
  files: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const suspicious = suspiciousPublicNames(env);
  if (suspicious.length > 0) {
    throw new Error(
      `Refusing to build: ${suspicious.join(', ')} would be published to every browser. ` +
        'Secrets must not use the NEXT_PUBLIC_ prefix.',
    );
  }
  const textFiles = files.filter((file) => TEXT_FILE.test(file));
  const contents = await Promise.all(
    textFiles.map(async (file) => ({
      file,
      text: await readFile(path.join(outDir, file), 'utf8'),
    })),
  );
  const leaks = findLeaks(contents, env);
  if (leaks.length > 0) {
    const list = leaks.map((leak) => `  ${leak.file}: ${leak.finding}`).join('\n');
    throw new Error(`Refusing to build: the output contains secrets.\n${list}`);
  }
  return textFiles.length;
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'),
    )
    .sort();
}

async function flattenSegmentFiles(outDir: string, files: readonly string[]): Promise<number> {
  const emptied = new Set<string>();
  let moved = 0;
  for (const file of files) {
    const target = flattenedSegmentPath(file);
    if (target === null) continue;
    await mkdir(path.dirname(path.join(outDir, target)), { recursive: true });
    await rename(path.join(outDir, file), path.join(outDir, target));
    emptied.add(path.posix.dirname(file));
    moved += 1;
  }
  // Remove the now-empty folders, deepest first; a folder that still holds anything stays.
  const dirs = [...emptied].sort((a, b) => b.length - a.length);
  for (const dir of dirs) {
    for (let current = dir; current.includes('__next.'); current = path.posix.dirname(current)) {
      await rmdir(path.join(outDir, current)).catch(() => undefined);
    }
  }
  return moved;
}

/** The code sandbox's files (scripts/sandbox-assets.ts): its frame keeps its own policy. */
export const isSandboxFile = (file: string): boolean => file.startsWith('sandbox/');

async function addContentSecurityPolicy(
  outDir: string,
  files: readonly string[],
  settings: CspSettings,
): Promise<PostbuildResult['pages']> {
  const pages: PostbuildResult['pages'] = [];
  for (const file of files.filter((name) => name.endsWith('.html') && !isSandboxFile(name))) {
    const fullPath = path.join(outDir, file);
    const html = await readFile(fullPath, 'utf8');
    await writeFile(fullPath, injectCsp(html, settings), 'utf8');
    pages.push({ file, scriptHashes: inlineScriptHashes(html).length });
  }
  return pages;
}

export async function postbuild(
  outDir: string,
  options: PostbuildOptions = {},
): Promise<PostbuildResult> {
  const files = await listFiles(outDir);
  if (!files.some((file) => file.endsWith('.html'))) {
    throw new Error(`No HTML files found in ${outDir}`);
  }
  const scannedFiles = await checkForSecrets(outDir, files, options.env ?? {});
  const movedSegments = await flattenSegmentFiles(outDir, files);
  const pages = await addContentSecurityPolicy(outDir, await listFiles(outDir), options.csp ?? {});
  return { movedSegments, pages, scannedFiles };
}

if (import.meta.main) {
  // Production mode, like `next build`: .env.production.local, .env.local, .env.production, .env.
  nextEnv.loadEnvConfig(path.resolve(import.meta.dirname, '..'), false, {
    info: () => undefined,
    error: (...args: unknown[]) => {
      console.error(...args);
    },
  });
  const result = await postbuild(path.resolve(process.argv[2] ?? 'out'), {
    csp: { supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL },
    env: process.env,
  });
  console.log(`Checked ${String(result.scannedFiles)} output files for secrets: none found`);
  if (result.movedSegments > 0) {
    console.log(`Moved ${String(result.movedSegments)} segment prefetch file(s) to flat names`);
  }
  for (const page of result.pages) {
    console.log(`CSP  ${page.file}  (${String(page.scriptHashes)} inline script hashes)`);
  }
}
