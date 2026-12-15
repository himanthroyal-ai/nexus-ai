import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCsp } from '../scripts/csp.ts';
import { postbuild } from '../scripts/postbuild.ts';

const hashOf = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const PAGE = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>';

let outDir: string;

async function put(relativePath: string, content: string): Promise<void> {
  const fullPath = path.join(outDir, relativePath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, 'utf8');
}

const read = (relativePath: string) => readFile(path.join(outDir, relativePath), 'utf8');

/** Every file and folder in the output, folders marked with a trailing slash. */
async function listing(): Promise<string[]> {
  const entries = await readdir(outDir, { recursive: true, withFileTypes: true });
  return entries
    .map((entry) => {
      const relative = path.relative(outDir, path.join(entry.parentPath, entry.name));
      return relative.replaceAll('\\', '/') + (entry.isDirectory() ? '/' : '');
    })
    .sort();
}

beforeEach(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'nexus-postbuild-'));
});

afterEach(async () => {
  await rm(outDir, { recursive: true, force: true });
});

describe('postbuild', () => {
  it('moves nested segment files to flat names and removes the emptied folders', async () => {
    // The layout a Windows `next build` produces (see scripts/segments.ts).
    await put('index.html', PAGE);
    await put('__next._tree.txt', 'tree');
    await put('__next.!KGFwcCk/__PAGE__.txt', 'root page');
    await put('_not-found/__next._tree.txt', 'not-found tree');
    await put('_not-found/__next._not-found/__PAGE__.txt', 'not-found page');
    await put('docs/__next.docs/a/@modal/__PAGE__.txt', 'modal');
    await put('docs/__next.docs/b/__PAGE__.txt', 'b');

    const result = await postbuild(outDir);

    expect(result.movedSegments).toBe(4);
    expect(await listing()).toEqual(
      [
        '__next.!KGFwcCk.__PAGE__.txt',
        '__next._tree.txt',
        '_not-found/',
        '_not-found/__next._not-found.__PAGE__.txt',
        '_not-found/__next._tree.txt',
        'docs/',
        'docs/__next.docs.a.@modal.__PAGE__.txt',
        'docs/__next.docs.b.__PAGE__.txt',
        'index.html',
      ].sort(),
    );
    expect(await read('__next.!KGFwcCk.__PAGE__.txt')).toBe('root page');
    expect(await read('docs/__next.docs.a.@modal.__PAGE__.txt')).toBe('modal');
  });

  it('changes nothing but the pages when the export is already flat (Linux builds)', async () => {
    await put('index.html', PAGE);
    await put('__next._tree.txt', 'tree');
    await put('__next.!KGFwcCk.__PAGE__.txt', 'root page');

    const result = await postbuild(outDir);

    expect(result.movedSegments).toBe(0);
    expect(await listing()).toEqual(
      ['__next.!KGFwcCk.__PAGE__.txt', '__next._tree.txt', 'index.html'].sort(),
    );
  });

  it('gives every page a policy that allows exactly its own inline scripts', async () => {
    await put(
      'index.html',
      '<!DOCTYPE html><html><head><meta charset="utf-8"><script>boot()</script>' +
        '<script src="/_next/static/chunks/app.js" async=""></script></head>' +
        '<body><script>self.__next_f.push([1])</script></body></html>',
    );
    await put('404.html', PAGE);
    await put('_not-found/index.html', PAGE.replace('<body>', '<body><script>nf()</script>'));

    const result = await postbuild(outDir);

    expect(result.pages).toEqual([
      { file: '404.html', scriptHashes: 0 },
      { file: '_not-found/index.html', scriptHashes: 1 },
      { file: 'index.html', scriptHashes: 2 },
    ]);

    const policyOf = async (file: string) =>
      /<meta http-equiv="Content-Security-Policy" content="([^"]*)"\/>/.exec(await read(file))?.[1];

    expect(await policyOf('index.html')).toBe(
      buildCsp([hashOf('boot()'), hashOf('self.__next_f.push([1])')]),
    );
    expect(await policyOf('404.html')).toBe(buildCsp([]));
    expect(await policyOf('_not-found/index.html')).toBe(buildCsp([hashOf('nf()')]));

    // The policy must come before the first script it governs.
    const html = await read('index.html');
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script'));
  });

  it('leaves the code sandbox’s frame to its own, stricter policy', async () => {
    const frame = '<!doctype html><title>sandbox</title><script src="host.js"></script>';
    await put('index.html', PAGE);
    await put('sandbox/index.html', frame);

    const result = await postbuild(outDir);

    expect(result.pages.map((page) => page.file)).toEqual(['index.html']);
    expect(await read('sandbox/index.html')).toBe(frame);
  });

  it('builds the policy from the settings the pages were built with', async () => {
    await put('index.html', PAGE);
    await postbuild(outDir, { csp: { supabaseUrl: 'https://abc.supabase.co' } });
    expect(await read('index.html')).toContain(
      "connect-src 'self' https://abc.supabase.co/auth/v1/ " +
        'https://abc.supabase.co/storage/v1/object/upload/sign/ ' +
        'https://abc.supabase.co/storage/v1/object/sign/;',
    );
  });

  it('checks every file for secrets, whatever its type, and reports how many it read', async () => {
    await put('index.html', PAGE);
    await put('_next/static/chunks/app.js', 'console.log(1)');
    await put('_next/static/media/font.woff2', 'binary');
    const result = await postbuild(outDir, { env: {} });
    expect(result.scannedFiles).toBe(3);
  });

  it.each([
    ['a source file', '_next/static/media/parse.worker.abc.ts', 'const k = "sb_secret_x";'],
    ['a file of a type no list foresaw', '_next/static/media/data.bin', 'sb_secret_x'],
    ['a file with no extension', 'LICENSE', 'sb_secret_x'],
  ])('finds a secret in %s', async (_, file, text) => {
    await put('index.html', PAGE);
    await put(file, text);
    await expect(postbuild(outDir, { env: {} })).rejects.toThrow(`${file}: a Supabase secret key`);
  });

  it('finds a secret inside a binary file, as its bytes', async () => {
    await put('index.html', PAGE);
    const bytes = Buffer.concat([
      Buffer.from([0, 1, 2, 0xff]),
      Buffer.from('sb_secret_x'),
      Buffer.from([0]),
    ]);
    await writeFile(path.join(outDir, 'module.wasm'), bytes);
    await expect(postbuild(outDir, { env: {} })).rejects.toThrow(
      'module.wasm: a Supabase secret key',
    );
  });

  it('removes source files nothing loads, before anything else is done', async () => {
    await put('index.html', PAGE);
    await put('_next/static/chunks/turbopack-worker-1.js', 'importScripts("/chunks/w.js")');
    await put('_next/static/media/parse.worker.abc.ts', 'import { x } from "./parse";');
    const result = await postbuild(outDir, { env: {} });
    expect(result.removedSources).toEqual(['_next/static/media/parse.worker.abc.ts']);
    expect(await listing()).not.toContain('_next/static/media/parse.worker.abc.ts');
  });

  it('stops when something names a source file, which it may load', async () => {
    await put('index.html', PAGE);
    await put(
      '_next/static/chunks/app.js',
      'new Worker("/_next/static/media/parse.worker.abc.ts")',
    );
    await put('_next/static/media/parse.worker.abc.ts', 'export {};');
    await expect(postbuild(outDir, { env: {} })).rejects.toThrow(
      /parse\.worker\.abc\.ts is source code, and _next\/static\/chunks\/app\.js names it/,
    );
    expect(await listing()).toContain('_next/static/media/parse.worker.abc.ts');
  });

  it('stops before changing anything when the output contains a secret', async () => {
    await put('index.html', PAGE);
    await put('_next/static/chunks/app.js', 'const key="sb_secret_abc123"');
    await expect(postbuild(outDir)).rejects.toThrow(
      /output contains secrets\.\n {2}_next\/static\/chunks\/app\.js: a Supabase secret key/,
    );
    expect(await read('index.html')).toBe(PAGE);
  });

  it('stops when a public build setting is named like a secret', async () => {
    await put('index.html', PAGE);
    await expect(
      postbuild(outDir, { env: { NEXT_PUBLIC_SUPABASE_SECRET_KEY: 'x' } }),
    ).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_SECRET_KEY would be published/);
  });

  it('refuses an output folder without pages', async () => {
    await put('__next._tree.txt', 'tree');
    await expect(postbuild(outDir)).rejects.toThrow(/No HTML files found/);
  });

  it('refuses to run twice on the same output instead of stacking policies', async () => {
    await put('index.html', PAGE);
    await postbuild(outDir);
    await expect(postbuild(outDir)).rejects.toThrow(/already has a Content-Security-Policy/);
  });
});
