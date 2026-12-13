/**
 * Copies pdf.js's character maps into public/pdfjs/cmaps, where the document reader fetches
 * them: PDFs in Chinese, Japanese and Korean often need them for their text. They come from the
 * installed pdfjs-dist, so they always match its version, and git ignores the folder. Runs
 * before `next dev` and `next build`.
 */
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

/** pdfjs-dist's folder of character maps, with their licence. */
export const CMAP_SOURCE = path.join(
  path.dirname(require.resolve('pdfjs-dist/package.json')),
  'cmaps',
);
export const CMAP_TARGET = path.resolve(import.meta.dirname, '../public/pdfjs/cmaps');

/** Replaces the target folder with the maps (and their licence); resolves to how many maps. */
export async function copyCharacterMaps(
  source: string = CMAP_SOURCE,
  target: string = CMAP_TARGET,
): Promise<number> {
  const files = (await readdir(source)).filter((name) => name.endsWith('.bcmap'));
  if (files.length === 0) throw new Error(`No character maps found in ${source}`);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  await Promise.all(
    [...files, 'LICENSE'].map((name) => copyFile(path.join(source, name), path.join(target, name))),
  );
  return files.length;
}

if (import.meta.main) {
  const count = await copyCharacterMaps();
  console.log(`pdf.js character maps: ${String(count)} copied to public/pdfjs/cmaps`);
}
