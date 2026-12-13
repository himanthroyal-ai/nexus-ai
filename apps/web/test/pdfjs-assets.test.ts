import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CMAP_SOURCE, copyCharacterMaps } from '../scripts/pdfjs-assets.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'nexus-cmaps-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('copyCharacterMaps', () => {
  it('replaces the target with the maps and their licence', async () => {
    const source = path.join(dir, 'source');
    const target = path.join(dir, 'public', 'pdfjs', 'cmaps');
    await mkdir(source);
    for (const name of ['UniGB-UCS2-H.bcmap', 'Adobe-GB1-UCS2.bcmap', 'LICENSE', 'notes.txt']) {
      await writeFile(path.join(source, name), name);
    }
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'Old-Map.bcmap'), 'stale');

    expect(await copyCharacterMaps(source, target)).toBe(2);
    expect((await readdir(target)).sort()).toEqual([
      'Adobe-GB1-UCS2.bcmap',
      'LICENSE',
      'UniGB-UCS2-H.bcmap',
    ]);
  });

  it('fails rather than copy nothing', async () => {
    await expect(copyCharacterMaps(dir, path.join(dir, 'target'))).rejects.toThrow(
      /No character maps/,
    );
  });

  it('finds the maps in the installed pdfjs-dist', () => {
    expect(existsSync(path.join(CMAP_SOURCE, 'UniGB-UCS2-H.bcmap'))).toBe(true);
    expect(existsSync(path.join(CMAP_SOURCE, 'LICENSE'))).toBe(true);
  });
});
