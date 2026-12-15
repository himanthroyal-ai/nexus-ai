import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  budgetFor,
  firstLoads,
  overBudget,
  totalGzip,
  weighPage,
  weightReport,
  type PageWeight,
} from '../scripts/page-weight.ts';

const HEAD = [
  '<link rel="preload" href="/_next/static/media/font.woff2" as="font" crossorigin="" type="font/woff2"/>',
  '<link rel="stylesheet" href="/_next/static/chunks/a.css" data-precedence="next"/>',
  '<link rel="preload" as="script" fetchPriority="low" href="/_next/static/chunks/late.js"/>',
  '<link rel="icon" href="/icon.svg?icon.x.svg" sizes="any" type="image/svg+xml"/>',
  '<link rel="stylesheet" href="https://cdn.example.com/x.css"/>',
  '<script src="/_next/static/chunks/main.js" async=""></script>',
  '<script src="/_next/static/chunks/main.js" async=""></script>',
  '<script src="/_next/static/chunks/polyfills.js" noModule=""></script>',
  '<script>self.__next_f.push([1,"inline"])</script>',
].join('');

describe('the pages’ first loads', () => {
  it('counts scripts, styles and preloaded fonts once each, not the noModule one or other sites', () => {
    expect(firstLoads(HEAD)).toEqual({
      script: ['/_next/static/chunks/main.js', '/_next/static/chunks/late.js'],
      css: ['/_next/static/chunks/a.css'],
      font: ['/_next/static/media/font.woff2'],
    });
  });

  describe('weighed from a build', () => {
    let out: string;
    beforeEach(async () => {
      out = await mkdtemp(path.join(tmpdir(), 'nexus-weight-'));
      await mkdir(path.join(out, '_next/static/chunks'), { recursive: true });
      await mkdir(path.join(out, '_next/static/media'), { recursive: true });
      await writeFile(
        path.join(out, 'chat.html'),
        `<!DOCTYPE html><html><head>${HEAD}</head></html>`,
      );
      await writeFile(path.join(out, '_next/static/chunks/main.js'), 'x'.repeat(4_000));
      await writeFile(path.join(out, '_next/static/chunks/late.js'), 'y'.repeat(1_000));
      await writeFile(path.join(out, '_next/static/chunks/polyfills.js'), 'z'.repeat(9_000));
      await writeFile(path.join(out, '_next/static/chunks/a.css'), 'a{}'.repeat(100));
      await writeFile(path.join(out, '_next/static/media/font.woff2'), Buffer.alloc(2_048, 7));
    });
    afterEach(async () => {
      await rm(out, { recursive: true, force: true });
    });

    it('sums raw and gzipped sizes, fonts as they are', () => {
      const weight = weighPage(out, 'chat.html');
      expect(weight).toMatchObject({
        page: 'chat.html',
        files: 5,
        script: 5_000,
        css: 300,
        font: 2_048,
      });
      expect(weight.gzip.script).toBeGreaterThan(0);
      expect(weight.gzip.script).toBeLessThan(5_000);
      expect(totalGzip(weight)).toBe(
        weight.gzip.html + weight.gzip.script + weight.gzip.css + 2_048,
      );
      expect(weightReport([weight])).toContain('| `/chat` | 5 |');
    });
  });
});

describe('the weight budgets', () => {
  const weight = (page: string, scriptKb: number, otherKb: number): PageWeight => ({
    page,
    files: 2,
    html: 0,
    script: 0,
    css: 0,
    font: otherKb * 1024,
    gzip: { html: 0, script: scriptKb * 1024, css: 0 },
  });

  it('holds each page to its budget, the chat page to its own', () => {
    expect(budgetFor('settings.html')).toEqual({ scriptKb: 330, totalKb: 500 });
    expect(budgetFor('chat.html')).toEqual({ scriptKb: 410, totalKb: 580 });
    expect(overBudget(weight('settings.html', 330, 170))).toEqual([]);
    expect(overBudget(weight('settings.html', 331, 0))).toEqual([
      'settings.html: 331 KB of scripts (budget 330)',
    ]);
    expect(overBudget(weight('settings.html', 300, 201))).toEqual([
      'settings.html: 501 KB in all (budget 500)',
    ]);
    expect(overBudget(weight('chat.html', 400, 100))).toEqual([]);
    expect(overBudget(weight('chat.html', 411, 0))).toHaveLength(1);
  });
});
