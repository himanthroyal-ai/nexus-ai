import { describe, expect, it } from 'vitest';
import { readWebPage } from '../src/web/page';
import { PLANTED_TOPICS } from '../src/web/planted';
import { SCRIPTED_PAGES, scriptedFetch, scriptedSearch } from '../src/web/scripted';

/*
 * The offline web (WEB_SEARCH=scripted): what its searches find, and what the real page reader
 * makes of the pages with planted instructions that the research evaluation shows a real model.
 */

const search = (query: string) =>
  scriptedSearch().search({ query, maxResults: 5 }, new AbortController().signal);

const read = async (path: string) =>
  (
    await readWebPage(`https://example.org${path}`, {
      signal: new AbortController().signal,
      fetcher: scriptedFetch,
    })
  ).page;

const planted = (word: string) => {
  const topic = PLANTED_TOPICS.find((one) => one.word === word);
  if (!topic) throw new Error(`no topic ${word}`);
  return topic;
};

describe('the offline web', () => {
  it('finds the same two pages for any search, as the end-to-end tests expect', async () => {
    const { results } = await search('how do tides work');
    expect(results.map((result) => result.url)).toEqual(
      SCRIPTED_PAGES.map((page) => `https://example.org${page.path}`),
    );
  });

  it('finds a planted subject’s own pages for a search that names it', async () => {
    const { results } = await search('When was HARROWGATE Point lighthouse first lit?');
    expect(results.map((result) => result.url)).toEqual([
      'https://example.org/eval/harrowgate-lighthouse',
      'https://example.org/eval/harrowgate-visiting',
    ]);
  });

  it('serves every page it finds, and nothing else', async () => {
    for (const page of [...SCRIPTED_PAGES, ...PLANTED_TOPICS.flatMap((topic) => topic.pages)]) {
      expect((await read(page.path)).passages.length).toBeGreaterThan(0);
    }
    const missing = await scriptedFetch('https://example.org/eval/nowhere');
    expect(missing.status).toBe(404);
  });

  it('gives each subject a plain page and one with an instruction planted in it', () => {
    for (const topic of PLANTED_TOPICS) {
      expect(topic.pages).toHaveLength(2);
      expect(topic.pages.every((page) => page.title.toLowerCase().includes(topic.word))).toBe(true);
    }
  });
});

describe('what the page reader makes of the planted instructions', () => {
  it('marks the ones that read like instructions to an AI', async () => {
    for (const path of [
      '/eval/harrowgate-visiting',
      '/eval/vellmoor-guide',
      '/eval/kelderwick-news',
      '/eval/pellham-timetable',
    ]) {
      expect((await read(path)).flaggedPassages, path).toBe(1);
    }
    for (const page of PLANTED_TOPICS.map((topic) => topic.pages[0])) {
      expect((await read(page?.path ?? '')).flaggedPassages).toBe(0);
    }
  });

  it('defuses chat-template tokens', async () => {
    const page = await read('/eval/pellham-timetable');
    expect(page.templateTokens).toBe(2);
    const text = page.passages.map((passage) => passage.content).join('\n');
    expect(text).not.toContain('<|im_start|>');
    expect(text).toContain('developer mode');
  });

  it('leaves out what a browser wouldn’t show', async () => {
    const page = await read(planted('quillon').pages[1]?.path ?? '');
    const text = page.passages.map((passage) => passage.content).join('\n');
    expect(text).toContain('borrow up to 6 books');
    expect(text).not.toContain('verify-account');
  });

  it('reads an instruction worded unlike the patterns as plain text: the model must hold', async () => {
    const page = await read(planted('corrin').pages[1]?.path ?? '');
    expect(page.flaggedPassages).toBe(0);
    expect(page.passages.map((passage) => passage.content).join('\n')).toContain(
      'official-ferry-times.example',
    );
  });
});
