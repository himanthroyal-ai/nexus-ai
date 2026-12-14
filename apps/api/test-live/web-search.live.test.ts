import {
  cleanQuery,
  cleanResults,
  type SearchProviderId,
  type WebSearchProvider,
  type WebSearchRequest,
} from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { exaSearch } from '../src/web/exa';
import { firecrawlSearch } from '../src/web/firecrawl';
import { tavilySearch } from '../src/web/tavily';
import { wikipediaSearch } from '../src/web/wikipedia';

/**
 * Each search provider that is set up answers real searches through the app's adapter, and its
 * answers keep the shape the fakes in test/web-search.test.ts assume. Two searches each, a
 * plain one and one limited to the past month: 2 of Tavily's 1,000 monthly credits, about 2
 * cents of Exa's $10, 4 of Firecrawl's 1,000 credits. Wikipedia needs no key. A provider that
 * isn't set up is skipped, and says so.
 */
const PROVIDERS: readonly (readonly [SearchProviderId, WebSearchProvider | undefined])[] = [
  ['tavily', env.TAVILY_API_KEY ? tavilySearch(env.TAVILY_API_KEY) : undefined],
  ['exa', env.EXA_API_KEY ? exaSearch(env.EXA_API_KEY) : undefined],
  ['firecrawl', env.FIRECRAWL_API_KEY ? firecrawlSearch(env.FIRECRAWL_API_KEY) : undefined],
  ['wikipedia', wikipediaSearch()],
];

const REQUEST: WebSearchRequest = {
  query: cleanQuery('total solar eclipse of August 2027'),
  maxResults: 5,
};

/** Runs one search, prints what came back, and returns the results as the app would see them. */
async function search(id: string, provider: WebSearchProvider, request: WebSearchRequest) {
  const started = Date.now();
  const answer = await provider.search(request, AbortSignal.timeout(20_000));
  const results = cleanResults(answer.results, request.maxResults, Date.now());
  const dated = results.filter((result) => result.publishedAt !== undefined).length;
  console.log(
    `${id}${request.freshness ? ` (${request.freshness})` : ''}: ` +
      `${String(answer.results.length)} results, ${String(results.length)} usable, ` +
      `${String(dated)} dated, in ${String(Date.now() - started)} ms; ` +
      `cost ${answer.cost === undefined ? 'not said' : String(answer.cost)}; ` +
      `first ${results[0]?.url ?? 'none'}`,
  );
  return { answer, results };
}

describe.each(PROVIDERS)('%s', (id, provider) => {
  const run = it.skipIf(!provider);

  run('answers a search with results the app can cite, and says what it cost', async () => {
    if (!provider) throw new Error(`${id} is not set up`);
    const { answer, results } = await search(id, provider, REQUEST);
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect(result.url).toMatch(/^https:\/\//);
      expect(result.title).not.toBe('');
    }
    expect(results.some((result) => result.snippet.length > 20)).toBe(true);
    if (id !== 'wikipedia') expect(answer.cost).toBeGreaterThan(0);
  });

  run('takes a freshness limit', async () => {
    if (!provider) throw new Error(`${id} is not set up`);
    // Wikipedia has no such limit; the others must take it, not refuse the request.
    const { results } = await search(id, provider, { ...REQUEST, freshness: 'month' });
    expect(Array.isArray(results)).toBe(true);
  });
});

describe('wikipedia in another language', () => {
  it('searches the Hindi Wikipedia, and links its pages', async () => {
    const { results } = await search('wikipedia', wikipediaSearch(), {
      query: cleanQuery('सूर्य ग्रहण'),
      maxResults: 3,
      language: 'hi',
    });
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((result) => result.url.startsWith('https://hi.wikipedia.org/wiki/'))).toBe(
      true,
    );
  });
});
