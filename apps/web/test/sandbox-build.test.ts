import { readdir, readFile, mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sandboxFileName, sandboxLanguage } from '@/lib/sandbox/protocol';
import { buildSandbox, PYODIDE_FILES, PYODIDE_SOURCE } from '../scripts/sandbox-assets.ts';

describe('sandboxLanguage', () => {
  it('runs Python and JavaScript, by any of their usual names', () => {
    for (const name of ['python', 'py', 'Python3', 'PY'])
      expect(sandboxLanguage(name)).toBe('python');
    for (const name of ['javascript', 'js', 'mjs', 'cjs', 'JS']) {
      expect(sandboxLanguage(name)).toBe('javascript');
    }
  });

  it('runs nothing else', () => {
    for (const name of [undefined, '', 'ts', 'typescript', 'bash', 'sh', 'html', 'pythonx']) {
      expect(sandboxLanguage(name)).toBeUndefined();
    }
  });
});

describe('sandboxFileName', () => {
  it('keeps a file’s own name, without folders or odd characters', () => {
    expect(sandboxFileName('sales.csv')).toBe('sales.csv');
    expect(sandboxFileName('C:\\Users\\me\\Q1 sales.csv')).toBe('Q1 sales.csv');
    expect(sandboxFileName('../../etc/passwd')).toBe('passwd');
    expect(sandboxFileName('data;rm -rf.csv')).toBe('data_rm -rf.csv');
    expect(sandboxFileName('रिपोर्ट.csv')).toBe('रिपोर्ट.csv');
  });

  it('never gives a hidden, empty or overlong name', () => {
    expect(sandboxFileName('.bashrc')).toBe('bashrc');
    expect(sandboxFileName('...')).toBe('file');
    expect(sandboxFileName('folder/')).toBe('file');
    expect(sandboxFileName(`${'a'.repeat(300)}.csv`)).toHaveLength(100);
  });
});

describe('buildSandbox', () => {
  let dir: string;
  let target: string;
  let built: Awaited<ReturnType<typeof buildSandbox>>;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'nexus-sandbox-'));
    target = path.join(dir, 'sandbox');
    // A stale file from an older build goes.
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'old.js'), 'stale');
    built = await buildSandbox(target);
  }, 120_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the frame, its script, the runner and Pyodide by version', async () => {
    const { version } = JSON.parse(
      await readFile(path.join(PYODIDE_SOURCE, 'package.json'), 'utf8'),
    ) as { version: string };
    expect(built.pyodideDir).toBe(`pyodide-${version}/`);
    const top = (await readdir(target)).sort();
    expect(top).toContain('index.html');
    expect(top).toContain('host.js');
    expect(top).toContain('runner.mjs');
    expect(top).not.toContain('old.js');
    expect((await readdir(path.join(target, built.pyodideDir))).sort()).toEqual(
      [...PYODIDE_FILES, 'NOTICE.txt'].sort(),
    );
  });

  it('gives the frame no inline script, so its policy needs none', async () => {
    const html = await readFile(path.join(target, 'index.html'), 'utf8');
    expect(html).toContain('<script src="host.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  });

  it('bundles the runner whole: no package imports left, and Pyodide’s folder named', async () => {
    const runner = await readFile(path.join(target, 'runner.mjs'), 'utf8');
    expect(runner).not.toMatch(/\bfrom\s*["'](?![./])/);
    expect(runner).not.toMatch(/\bimport\s*["'](?![./])/);
    expect(runner).toContain(built.pyodideDir);
    expect(runner).not.toContain('PYODIDE_DIR');
  });
});
