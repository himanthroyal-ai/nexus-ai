import { describe, expect, it } from 'vitest';
import { readWebPage } from '../src/web/page';

/**
 * Real public pages read through the app's reader (`pnpm test:live`): what comes back is the
 * page's own text, without its menus, footnote marks or "[edit]" links, with its title and
 * language. The pages are free to read: no key is needed, and nothing is sent but the request.
 */
const PAGES: readonly (readonly [name: string, address: string, word: string])[] = [
  [
    'a Wikipedia article',
    'https://en.wikipedia.org/wiki/Solar_eclipse_of_August_2,_2027',
    'totality',
  ],
  ['a long Wikipedia article', 'https://en.wikipedia.org/wiki/Moon', 'Earth'],
  ['a Hindi Wikipedia article', 'https://hi.wikipedia.org/wiki/चन्द्रमा', 'पृथ्वी'],
  [
    'a documentation page that has moved',
    'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/p',
    'paragraph',
  ],
  ['a government page', 'https://www.gov.uk/bank-holidays', 'bank holiday'],
];

/** Text that belongs to a page's furniture, never to its content. */
const FURNITURE = [
  'Jump to content',
  '[edit]',
  'Main menu',
  'Privacy policy',
  'Toggle the',
  'Edit links',
  'View history',
  'What links here',
];

describe.each(PAGES)('%s', (_name, address, word) => {
  it('reads its text, and nothing around it', async () => {
    const started = Date.now();
    const { page, requests } = await readWebPage(address, {
      signal: AbortSignal.timeout(30_000),
    });
    const text = page.passages.map((passage) => passage.content).join('\n');
    console.log(
      `${page.url}: "${page.title}", ${page.language ?? 'language unsure'}, ` +
        `${String(page.passages.length)} passages, ${String(text.length)} characters, ` +
        `${page.truncated ? 'cut short' : 'whole'}, published ${page.publishedAt ?? 'not said'}, ` +
        `${String(requests)} requests in ${String(Date.now() - started)} ms, ` +
        `${String(page.flaggedPassages)} flagged\n  starts: ${text.slice(0, 1_500).replace(/\n/g, ' / ')}`,
    );
    expect(page.passages.length).toBeGreaterThan(3);
    expect(page.title).not.toBe(page.site);
    expect(text.toLowerCase()).toContain(word.toLowerCase());
    for (const furniture of FURNITURE) expect(text).not.toContain(furniture);
  });
});
