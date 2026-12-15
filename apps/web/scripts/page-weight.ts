// The pages' weight (Phase 10, task 8): what each page of the static export loads before it is
// usable, and a budget it must stay within. Run after a build:
//   node scripts/page-weight.ts out [report.md]
// It counts a page's HTML, the scripts it loads (not the `noModule` one, which only browsers
// too old to run modules fetch), its stylesheets and the fonts it preloads, once each, raw and
// gzipped (level 6, as servers compress by default). Code loaded later (the document readers,
// the code sandbox's runtimes) isn't counted: no page waits for it.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * The most a page may load first, gzipped: its scripts, and everything with it. About 10% above
 * what was measured (2026-12-16), so a change that adds weight is noticed: raise one only for a
 * reason written beside it. The chat page carries the Markdown renderer besides the rest.
 */
export const BUDGETS = {
  default: { scriptKb: 330, totalKb: 500 },
  'chat.html': { scriptKb: 410, totalKb: 580 },
} as const satisfies Record<string, { scriptKb: number; totalKb: number }>;

export function budgetFor(page: string): { scriptKb: number; totalKb: number } {
  return page in BUDGETS ? BUDGETS[page as keyof typeof BUDGETS] : BUDGETS.default;
}

export interface PageWeight {
  readonly page: string;
  readonly files: number;
  readonly html: number;
  readonly script: number;
  readonly css: number;
  readonly font: number;
  /** Gzipped sizes, in bytes. */
  readonly gzip: { readonly html: number; readonly script: number; readonly css: number };
}

const SKIPPED_DIRS = new Set(['_next', 'pdfjs']);

function pages(root: string, dir = root): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIPPED_DIRS.has(name) ? [] : pages(root, path);
    return name.endsWith('.html') ? [relative(root, path).replaceAll('\\', '/')] : [];
  });
}

/** The same-origin files a page's HTML loads first, by kind. */
export function firstLoads(html: string): { script: string[]; css: string[]; font: string[] } {
  const attribute = (tag: string, name: string) =>
    new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1];
  const script = new Set<string>();
  const css = new Set<string>();
  const font = new Set<string>();
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gu)) {
    const src = attribute(tag, 'src');
    if (src !== undefined && !/\snoModule\b/iu.test(tag)) script.add(src);
  }
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gu)) {
    const href = attribute(tag, 'href');
    const rel = attribute(tag, 'rel');
    if (href === undefined) continue;
    if (rel === 'stylesheet') css.add(href);
    else if (rel === 'preload' && attribute(tag, 'as') === 'font') font.add(href);
    else if (rel === 'preload' && attribute(tag, 'as') === 'script') script.add(href);
  }
  const local = (paths: Set<string>) => [...paths].filter((path) => path.startsWith('/'));
  return { script: local(script), css: local(css), font: local(font) };
}

export function weighPage(root: string, page: string): PageWeight {
  const html = readFileSync(join(root, page));
  const loads = firstLoads(html.toString('utf8'));
  const read = (path: string) => readFileSync(join(root, path.split('?')[0] ?? path));
  const sum = (paths: string[], size: (bytes: Buffer) => number) =>
    paths.reduce((total, path) => total + size(read(path)), 0);
  const raw = (bytes: Buffer) => bytes.length;
  const gzipped = (bytes: Buffer) => gzipSync(bytes, { level: 6 }).length;
  return {
    page,
    files: 1 + loads.script.length + loads.css.length + loads.font.length,
    html: html.length,
    script: sum(loads.script, raw),
    css: sum(loads.css, raw),
    font: sum(loads.font, raw),
    gzip: {
      html: gzipped(html),
      script: sum(loads.script, gzipped),
      css: sum(loads.css, gzipped),
    },
  };
}

/** Fonts are already compressed: they count as they are. */
export const totalGzip = (weight: PageWeight) =>
  weight.gzip.html + weight.gzip.script + weight.gzip.css + weight.font;

export function overBudget(weight: PageWeight): string[] {
  const kb = (bytes: number) => bytes / 1024;
  const budget = budgetFor(weight.page);
  return [
    ...(kb(weight.gzip.script) > budget.scriptKb
      ? [
          `${weight.page}: ${kb(weight.gzip.script).toFixed(0)} KB of scripts (budget ${String(budget.scriptKb)})`,
        ]
      : []),
    ...(kb(totalGzip(weight)) > budget.totalKb
      ? [
          `${weight.page}: ${kb(totalGzip(weight)).toFixed(0)} KB in all (budget ${String(budget.totalKb)})`,
        ]
      : []),
  ];
}

export function weightReport(weights: readonly PageWeight[]): string {
  const kb = (bytes: number) => `${(bytes / 1024).toFixed(0)} KB`;
  return [
    '| Page | Files | HTML | Scripts | Styles | Fonts | Gzipped in all (scripts) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...weights.map(
      (weight) =>
        `| \`/${weight.page.replace(/(?:index)?\.html$/u, '')}\` | ${String(weight.files)} | ${kb(weight.html)} | ${kb(weight.script)} | ${kb(weight.css)} | ${kb(weight.font)} | ${kb(totalGzip(weight))} (${kb(weight.gzip.script)}) |`,
    ),
  ].join('\n');
}

if (import.meta.main) {
  const [root, reportPath] = process.argv.slice(2);
  if (root === undefined) throw new Error('Usage: node scripts/page-weight.ts <out> [report.md]');
  const weights = pages(root)
    .sort()
    .map((page) => weighPage(root, page));
  const report = weightReport(weights);
  console.log(report);
  if (reportPath !== undefined) writeFileSync(reportPath, `${report}\n`);
  const problems = weights.flatMap(overBudget);
  if (problems.length > 0) {
    console.error(`Pages over their weight budget:\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(
    `\n${String(weights.length)} pages within their budgets: ${String(BUDGETS.default.scriptKb)} KB of scripts and ${String(BUDGETS.default.totalKb)} KB in all, gzipped (the chat page ${String(BUDGETS['chat.html'].scriptKb)} and ${String(BUDGETS['chat.html'].totalKb)}).`,
  );
}
