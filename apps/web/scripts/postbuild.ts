/**
 * Runs after `next build` (see package.json "build"), with Node's built-in TypeScript support:
 *   node scripts/postbuild.ts out
 *
 * 1. Moves segment-prefetch files to the flat names the client requests (Windows workaround,
 *    see segments.ts).
 * 2. Adds a per-page Content-Security-Policy to every exported HTML file (see csp.ts).
 */
import { mkdir, readdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { injectCsp, inlineScriptHashes } from './csp.ts';
import { flattenedSegmentPath } from './segments.ts';

export interface PostbuildResult {
  /** Segment-prefetch files moved to their flat names (always 0 outside Windows). */
  movedSegments: number;
  /** Every HTML page that received a policy, with the number of inline scripts it allows. */
  pages: { file: string; scriptHashes: number }[];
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

async function addContentSecurityPolicy(
  outDir: string,
  files: readonly string[],
): Promise<PostbuildResult['pages']> {
  const pages: PostbuildResult['pages'] = [];
  for (const file of files.filter((name) => name.endsWith('.html'))) {
    const fullPath = path.join(outDir, file);
    const html = await readFile(fullPath, 'utf8');
    await writeFile(fullPath, injectCsp(html), 'utf8');
    pages.push({ file, scriptHashes: inlineScriptHashes(html).length });
  }
  return pages;
}

export async function postbuild(outDir: string): Promise<PostbuildResult> {
  const files = await listFiles(outDir);
  if (!files.some((file) => file.endsWith('.html'))) {
    throw new Error(`No HTML files found in ${outDir}`);
  }
  const movedSegments = await flattenSegmentFiles(outDir, files);
  const pages = await addContentSecurityPolicy(outDir, await listFiles(outDir));
  return { movedSegments, pages };
}

if (import.meta.main) {
  const result = await postbuild(path.resolve(process.argv[2] ?? 'out'));
  if (result.movedSegments > 0) {
    console.log(`Moved ${String(result.movedSegments)} segment prefetch file(s) to flat names`);
  }
  for (const page of result.pages) {
    console.log(`CSP  ${page.file}  (${String(page.scriptHashes)} inline script hashes)`);
  }
}
