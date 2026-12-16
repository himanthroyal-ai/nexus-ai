import {
  searchWeb,
  WebSearchError,
  type WebSearchProvider,
  type WebSearchRequest,
} from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { exaSearch } from '../src/web/exa';
import { firecrawlSearch } from '../src/web/firecrawl';
import { MAX_ANSWER_BYTES, PUBLIC_SITE, USER_AGENT } from '../src/web/http';
import { webSearchProviders } from '../src/web';
import { tavilySearch } from '../src/web/tavily';
import { wikipediaSearch } from '../src/web/wikipedia';
import { interceptFetch, json, type RecordedRequest } from './helpers/auth';

const REQUEST: WebSearchRequest = { query: 'solar eclipse 2027', maxResults: 5 };
const live = (): AbortSignal => new AbortController().signal;

const bodyOf = (request: RecordedRequest | undefined): unknown =>
  JSON.parse(request?.body ?? 'null');

/** The search's failure; a search that succeeds fails the test. */
const failure = (search: Promise<unknown>) =>
  search.then(
    () => {
      throw new Error('expected the search to fail');
    },
    (error: unknown) => error as WebSearchError,
  );

/** A provider that never answers: the request ends only when it is aborted, maybe already. */
const hanging = (request: RecordedRequest) =>
  new Promise<Response>((_resolve, reject) => {
    const stop = () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (request.signal?.aborted) stop();
    else request.signal?.addEventListener('abort', stop);
  });

const TAVILY_ANSWER = {
  query: REQUEST.query,
  results: [
    {
      title: 'Eclipse of 2 August 2027',
      url: 'https://eclipse.example/2027',
      content: 'The longest total eclipse of the century.',
      score: 0.92,
      published_date: '2026-11-02',
    },
    { title: null, url: 'https://news.example/a', content: 'Second.', score: 0.5 },
  ],
  usage: { credits: 1 },
  request_id: 'r-1',
  response_time: 1.1,
};

const EXA_ANSWER = {
  requestId: 'r-2',
  results: [
    {
      id: 'https://eclipse.example/2027',
      url: 'https://eclipse.example/2027',
      title: 'Eclipse of 2 August 2027',
      publishedDate: '2026-11-02T00:00:00.000Z',
      author: null,
      highlights: ['The longest total eclipse.', 'Visible from Egypt.'],
      highlightScores: [0.4, 0.3],
    },
  ],
  costDollars: { total: 0.005 },
};

const FIRECRAWL_ANSWER = {
  success: true,
  data: {
    web: [
      {
        url: 'https://eclipse.example/2027',
        title: 'Eclipse of 2 August 2027',
        description: 'The longest total eclipse of the century.',
        position: 1,
      },
    ],
  },
  creditsUsed: 2,
};

const WIKIPEDIA_ANSWER = {
  pages: [
    {
      id: 1,
      key: 'Solar_eclipse_of_August_2,_2027',
      title: 'Solar eclipse of August 2, 2027',
      excerpt:
        'A total <span class="searchmatch">solar</span> <span class="searchmatch">eclipse</span> ' +
        'will occur',
      matched_title: null,
      description: 'Total eclipse',
      thumbnail: null,
    },
    { id: 2, key: 'AC/DC', title: 'AC/DC', excerpt: 'Band', description: null, thumbnail: null },
  ],
};

describe('tavilySearch', () => {
  it('asks for a basic search, and nothing that costs more than its one credit', async () => {
    const requests = interceptFetch(() => json(TAVILY_ANSWER));
    await tavilySearch('tvly-test').search(REQUEST, live());

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.url.href).toBe('https://api.tavily.com/search');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer tvly-test');
    expect(bodyOf(requests[0])).toEqual({
      query: REQUEST.query,
      search_depth: 'basic',
      topic: 'general',
      max_results: 5,
      include_answer: false,
      include_raw_content: false,
      include_images: false,
      include_published_date: true,
      include_usage: true,
      auto_parameters: false,
    });
  });

  it('passes a freshness on as its time range', async () => {
    const requests = interceptFetch(() => json(TAVILY_ANSWER));
    await tavilySearch('tvly-test').search({ ...REQUEST, freshness: 'week' }, live());
    expect(bodyOf(requests[0])).toMatchObject({ time_range: 'week' });
  });

  it('reads the results, and what the search cost', async () => {
    interceptFetch(() => json(TAVILY_ANSWER));
    expect(await tavilySearch('tvly-test').search(REQUEST, live())).toEqual({
      results: [
        {
          url: 'https://eclipse.example/2027',
          title: 'Eclipse of 2 August 2027',
          snippet: 'The longest total eclipse of the century.',
          publishedAt: '2026-11-02',
        },
        {
          url: 'https://news.example/a',
          title: null,
          snippet: 'Second.',
          publishedAt: undefined,
        },
      ],
      cost: 1,
    });
  });

  it('leaves the cost to the chain when the answer does not say', async () => {
    interceptFetch(() => json({ ...TAVILY_ANSWER, usage: undefined }));
    const answer = await tavilySearch('tvly-test').search(REQUEST, live());
    expect(answer.cost).toBeUndefined();
  });

  it('tells a used-up allowance from a rate limit, a refused key and a refused request', async () => {
    const statusOf = async (status: number, headers: Record<string, string> = {}) => {
      interceptFetch(() => json({ detail: { error: 'no' } }, { status, headers }));
      return failure(tavilySearch('tvly-test').search(REQUEST, live()));
    };
    expect(await statusOf(432)).toMatchObject({ code: 'exhausted', status: 432 });
    expect(await statusOf(433)).toMatchObject({ code: 'exhausted', status: 433 });
    expect(await statusOf(429, { 'retry-after': '30' })).toMatchObject({
      code: 'rate_limited',
      retryAfterMs: 30_000,
    });
    expect(await statusOf(401)).toMatchObject({ code: 'unauthorized' });
    expect(await statusOf(400)).toMatchObject({ code: 'invalid_request' });
    expect(await statusOf(422)).toMatchObject({ code: 'invalid_request' });
    expect(await statusOf(408)).toMatchObject({ code: 'timeout' });
    expect(await statusOf(500)).toMatchObject({ code: 'unavailable' });
    expect(await statusOf(434)).toMatchObject({ code: 'unavailable' });
  });

  it('takes a Retry-After as a day at most, and ignores one it cannot read', async () => {
    interceptFetch(() => json({}, { status: 429, headers: { 'retry-after': '99999999' } }));
    expect(await failure(tavilySearch('tvly-test').search(REQUEST, live()))).toMatchObject({
      retryAfterMs: 86_400_000,
    });
    interceptFetch(() =>
      json({}, { status: 429, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } }),
    );
    expect(
      (await failure(tavilySearch('tvly-test').search(REQUEST, live()))).retryAfterMs,
    ).toBeUndefined();
  });
});

describe('exaSearch', () => {
  const NOW = Date.UTC(2026, 11, 13, 12);

  it('asks for a Lite search with highlights, its cheapest kind', async () => {
    const requests = interceptFetch(() => json(EXA_ANSWER));
    await exaSearch('exa-test', () => NOW).search(REQUEST, live());

    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.url.href).toBe('https://api.exa.ai/search');
    expect(requests[0]?.headers.get('x-api-key')).toBe('exa-test');
    expect(requests[0]?.headers.get('authorization')).toBeNull();
    expect(bodyOf(requests[0])).toEqual({
      query: REQUEST.query,
      type: 'lite',
      numResults: 5,
      contents: { highlights: true },
    });
  });

  it('turns a freshness into the earliest publication date', async () => {
    const requests = interceptFetch(() => json(EXA_ANSWER));
    await exaSearch('exa-test', () => NOW).search({ ...REQUEST, freshness: 'week' }, live());
    expect(bodyOf(requests[0])).toMatchObject({
      startPublishedDate: new Date(NOW - 7 * 86_400_000).toISOString(),
    });
  });

  it('joins the highlights into a snippet, and reads what the search cost', async () => {
    interceptFetch(() => json(EXA_ANSWER));
    expect(await exaSearch('exa-test').search(REQUEST, live())).toEqual({
      results: [
        {
          url: 'https://eclipse.example/2027',
          title: 'Eclipse of 2 August 2027',
          snippet: 'The longest total eclipse. … Visible from Egypt.',
          publishedAt: '2026-11-02T00:00:00.000Z',
        },
      ],
      cost: 0.005,
    });
  });

  it('takes 402 as its credit used up', async () => {
    interceptFetch(() => json({ error: 'credits' }, { status: 402 }));
    expect(await failure(exaSearch('exa-test').search(REQUEST, live()))).toMatchObject({
      code: 'exhausted',
    });
  });
});

describe('firecrawlSearch', () => {
  it('asks for web results only, without scraping the pages', async () => {
    const requests = interceptFetch(() => json(FIRECRAWL_ANSWER));
    await firecrawlSearch('fc-test').search({ ...REQUEST, freshness: 'month' }, live());

    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.url.href).toBe('https://api.firecrawl.dev/v2/search');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer fc-test');
    expect(bodyOf(requests[0])).toEqual({
      query: REQUEST.query,
      limit: 5,
      sources: [{ type: 'web' }],
      ignoreInvalidURLs: true,
      tbs: 'qdr:m',
    });
  });

  it('reads the results, and what the search cost', async () => {
    interceptFetch(() => json(FIRECRAWL_ANSWER));
    expect(await firecrawlSearch('fc-test').search(REQUEST, live())).toEqual({
      results: [
        {
          url: 'https://eclipse.example/2027',
          title: 'Eclipse of 2 August 2027',
          snippet: 'The longest total eclipse of the century.',
        },
      ],
      cost: 2,
    });
  });

  it('takes an answer without web results as none', async () => {
    interceptFetch(() => json({ success: true, data: {} }));
    expect(await firecrawlSearch('fc-test').search(REQUEST, live())).toEqual({ results: [] });
  });

  it('fails on an answer that says the search failed, and on 402', async () => {
    interceptFetch(() => json({ success: false, data: null }));
    expect(await failure(firecrawlSearch('fc-test').search(REQUEST, live()))).toMatchObject({
      code: 'unavailable',
    });
    interceptFetch(() => json({ success: false, error: 'credits' }, { status: 402 }));
    expect(await failure(firecrawlSearch('fc-test').search(REQUEST, live()))).toMatchObject({
      code: 'exhausted',
    });
  });
});

describe('wikipediaSearch', () => {
  it('searches the English Wikipedia by default, naming itself and sending no key', async () => {
    const requests = interceptFetch(() => json(WIKIPEDIA_ANSWER));
    await wikipediaSearch().search(REQUEST, live());

    const url = requests[0]?.url;
    expect(requests[0]?.method).toBe('GET');
    expect(url?.origin).toBe('https://en.wikipedia.org');
    expect(url?.pathname).toBe('/w/rest.php/v1/search/page');
    expect(url?.searchParams.get('q')).toBe(REQUEST.query);
    expect(url?.searchParams.get('limit')).toBe('5');
    expect(requests[0]?.headers.get('user-agent')).toBe(USER_AGENT);
    expect(requests[0]?.headers.get('authorization')).toBeNull();
  });

  it('searches in the language asked for, when it is on the list', async () => {
    const hostOf = async (language: string) => {
      const requests = interceptFetch(() => json({ pages: [] }));
      await wikipediaSearch().search({ ...REQUEST, language }, live());
      return requests[0]?.url.host;
    };
    expect(await hostOf('hi')).toBe('hi.wikipedia.org');
    expect(await hostOf('ta')).toBe('ta.wikipedia.org');
    expect(await hostOf('xx')).toBe('en.wikipedia.org');
    expect(await hostOf('evil.example/')).toBe('en.wikipedia.org');
    expect(await hostOf('EN')).toBe('en.wikipedia.org');
  });

  it('links each page as Wikipedia writes its address', async () => {
    interceptFetch(() =>
      json({
        pages: [
          { key: 'AC/DC', title: 'AC/DC' },
          { key: 'Washington,_D.C.', title: 'Washington, D.C.' },
          { key: 'Help:Contents', title: 'Help:Contents' },
          { key: 'What_Is_Love?', title: 'What Is Love?' },
          { key: 'Zürich', title: 'Zürich' },
          { key: 'Mercury_(planet)', title: 'Mercury (planet)' },
        ],
      }),
    );
    const answer = await wikipediaSearch().search(REQUEST, live());
    expect(answer.results.map((result) => result.url)).toEqual([
      'https://en.wikipedia.org/wiki/AC/DC',
      'https://en.wikipedia.org/wiki/Washington,_D.C.',
      'https://en.wikipedia.org/wiki/Help:Contents',
      'https://en.wikipedia.org/wiki/What_Is_Love%3F',
      'https://en.wikipedia.org/wiki/Z%C3%BCrich',
      'https://en.wikipedia.org/wiki/Mercury_(planet)',
    ]);
  });

  it('puts the description before the excerpt, and counts one request', async () => {
    interceptFetch(() => json(WIKIPEDIA_ANSWER));
    expect(await wikipediaSearch().search(REQUEST, live())).toEqual({
      results: [
        {
          url: 'https://en.wikipedia.org/wiki/Solar_eclipse_of_August_2,_2027',
          title: 'Solar eclipse of August 2, 2027',
          snippet: `Total eclipse — ${WIKIPEDIA_ANSWER.pages[0]?.excerpt ?? ''}`,
        },
        { url: 'https://en.wikipedia.org/wiki/AC/DC', title: 'AC/DC', snippet: 'Band' },
      ],
      cost: 1,
    });
  });
});

describe('reading answers', () => {
  const tavily = tavilySearch('tvly-test');

  it('refuses an answer that is not JSON, or not the shape it should be', async () => {
    interceptFetch(() => new Response('<html>Gateway</html>', { status: 200 }));
    expect(await failure(tavily.search(REQUEST, live()))).toMatchObject({
      code: 'bad_response',
    });
    interceptFetch(() => json({ results: 'none' }));
    expect(await failure(tavily.search(REQUEST, live()))).toMatchObject({
      code: 'bad_response',
    });
  });

  it('stops reading an answer that grows past its limit', async () => {
    const huge = JSON.stringify({
      results: [{ url: 'https://a.example', content: 'x'.repeat(MAX_ANSWER_BYTES) }],
    });
    interceptFetch(() => new Response(huge));
    const error = await failure(tavily.search(REQUEST, live()));
    expect(error.code).toBe('bad_response');
    expect(error.message).toBe('Tavily: the answer was too large');
  });

  it('calls a failed connection unavailable, and an abort cancelled', async () => {
    interceptFetch(() => {
      throw new TypeError('Network connection lost.');
    });
    expect(await failure(tavily.search(REQUEST, live()))).toMatchObject({ code: 'unavailable' });

    interceptFetch(hanging);
    const controller = new AbortController();
    const search = failure(tavily.search(REQUEST, controller.signal));
    controller.abort();
    expect(await search).toMatchObject({ code: 'cancelled' });
  });

  it('never puts a provider’s own words in its errors', async () => {
    interceptFetch(() =>
      json({ detail: { error: 'Your key tvly-secret is invalid' } }, { status: 401 }),
    );
    const error = await failure(tavily.search(REQUEST, live()));
    expect(error).toBeInstanceOf(WebSearchError);
    expect(error.message).toBe('Tavily: the API key was refused (401)');
  });

  it('never follows a redirect, which could carry the key elsewhere', async () => {
    for (const provider of [tavily, exaSearch('exa-test'), wikipediaSearch()]) {
      const requests = interceptFetch(
        () =>
          new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
      );
      expect(await failure(provider.search(REQUEST, live()))).toMatchObject({
        code: 'unavailable',
        status: 302,
      });
      expect(requests).toHaveLength(1);
      const init = vi.mocked(globalThis.fetch).mock.lastCall?.[1];
      expect(init?.redirect).toBe('manual');
    }
  });
});

describe('webSearchProviders', () => {
  const settings = (overrides: Partial<Cloudflare.Env> = {}): Cloudflare.Env => ({
    ...env,
    TAVILY_API_KEY: '',
    EXA_API_KEY: '',
    FIRECRAWL_API_KEY: '',
    ...overrides,
  });

  it('always has Wikipedia, which needs no key', () => {
    expect(webSearchProviders(settings()).map((provider) => provider.id)).toEqual(['wikipedia']);
  });

  it('adds each provider whose key is set', () => {
    const all = settings({
      TAVILY_API_KEY: 'tvly-test',
      EXA_API_KEY: 'exa-test',
      FIRECRAWL_API_KEY: 'fc-test',
    });
    expect(webSearchProviders(all).map((provider) => provider.id)).toEqual([
      'tavily',
      'exa',
      'firecrawl',
      'wikipedia',
    ]);
    const exaOnly = settings({ EXA_API_KEY: 'exa-test' });
    expect(webSearchProviders(exaOnly).map((provider) => provider.id)).toEqual([
      'exa',
      'wikipedia',
    ]);
  });
});

describe('searching through the chain', () => {
  const providers: WebSearchProvider[] = [
    tavilySearch('tvly-test'),
    exaSearch('exa-test'),
    firecrawlSearch('fc-test'),
    wikipediaSearch(),
  ];

  it('moves on from a used-up provider to the next, and cleans what it found', async () => {
    const requests = interceptFetch((request) =>
      request.url.host === 'api.tavily.com' ? json({}, { status: 432 }) : json(EXA_ANSWER),
    );
    const outcome = await searchWeb(REQUEST, providers, new Map(), { signal: live() });

    expect(requests.map((request) => request.url.host)).toEqual(['api.tavily.com', 'api.exa.ai']);
    expect(outcome).toMatchObject({
      ok: true,
      provider: 'exa',
      results: [
        {
          url: 'https://eclipse.example/2027',
          site: 'eclipse.example',
          title: 'Eclipse of 2 August 2027',
          snippet: 'The longest total eclipse. … Visible from Egypt.',
          publishedAt: '2026-11-02',
        },
      ],
      attempts: [
        { provider: 'tavily', outcome: 'exhausted' },
        { provider: 'exa', outcome: 'ok', cost: 0.005 },
      ],
    });
  });

  it('passes over a provider that does not answer in time', async () => {
    interceptFetch((request) =>
      request.url.host === 'api.tavily.com' ? hanging(request) : json(EXA_ANSWER),
    );
    const outcome = await searchWeb(REQUEST, providers, new Map(), {
      signal: live(),
      timeoutMs: 50,
    });
    expect(outcome).toMatchObject({
      ok: true,
      provider: 'exa',
      attempts: [
        { provider: 'tavily', outcome: 'failed' },
        { provider: 'exa', outcome: 'ok' },
      ],
    });
  });

  it('falls back to Wikipedia, whose match marks are removed', async () => {
    interceptFetch((request) =>
      request.url.host === 'en.wikipedia.org'
        ? json(WIKIPEDIA_ANSWER)
        : json({ error: 'down' }, { status: 503 }),
    );
    const outcome = await searchWeb(REQUEST, providers, new Map(), { signal: live() });
    expect(outcome.ok && outcome.results[0]).toEqual({
      url: 'https://en.wikipedia.org/wiki/Solar_eclipse_of_August_2,_2027',
      site: 'en.wikipedia.org',
      title: 'Solar eclipse of August 2, 2027',
      snippet: 'Total eclipse — A total solar eclipse will occur',
    });
    expect(outcome.attempts.map((attempt) => attempt.outcome)).toEqual([
      'failed',
      'failed',
      'failed',
      'ok',
    ]);
  });
});

describe('how the Worker names itself', () => {
  it('names the app and its public address, and nothing personal', () => {
    expect(PUBLIC_SITE).toBe('https://nexus-ai.nexus-ai-assistant.workers.dev');
    expect(USER_AGENT).toBe(
      'NEXUS-AI/1.0 (+https://nexus-ai.nexus-ai-assistant.workers.dev; web search for a chat app)',
    );
    expect(USER_AGENT).not.toMatch(/@|localhost|127\.0\.0\.1/);
  });
});
