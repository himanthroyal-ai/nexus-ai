import {
  WebSearchError,
  type SearchAttempt,
  type SearchProviderId,
  type SearchProviderReading,
  type WebSearchProvider,
} from '@nexus/core';
import { describe, expect, it, vi } from 'vitest';
import { webAccess, webPort, type SearchReadings, type SearchStateStore } from '../src/web';
import { readWebPage } from '../src/web/page';
import { interceptFetch } from './helpers/auth';

/*
 * The web as one request's tools reach it (Phase 8): a search counts against the user's daily
 * share before any provider is asked, and a page is read once a request. The logs name sites
 * and outcomes, never what was searched for or which page.
 */

const TRACE = 'a'.repeat(32);
const signal = new AbortController().signal;
const QUERY = 'symptoms of a rash on my left arm';
/** Mid-month: 1 December 2026 plus 15 days. */
const NOW = Date.UTC(2026, 11, 16);

function provider(id: SearchProviderId, search: WebSearchProvider['search']) {
  const calls: string[] = [];
  const wrapped: WebSearchProvider = {
    id,
    search(request, abort) {
      calls.push(request.query);
      return search(request, abort);
    },
  };
  return { provider: wrapped, calls };
}

const finds = (title: string) => () =>
  Promise.resolve({
    results: [{ url: `https://en.wikipedia.org/wiki/${title}`, title, snippet: `About ${title}` }],
    cost: 1,
  });

function store(readings: SearchReadings = new Map()) {
  const reads: string[] = [];
  const reports: SearchAttempt[][] = [];
  const state: SearchStateStore = {
    read(traceId) {
      reads.push(traceId);
      return Promise.resolve(readings);
    },
    report(attempts) {
      reports.push([...attempts]);
      return Promise.resolve();
    },
  };
  return { state, reads, reports };
}

const reading = (id: SearchProviderId, used: number): SearchProviderReading => ({
  id,
  health: { breaker: 'closed' },
  used,
});

/** Every logged entry, as one line of JSON each. */
function logs() {
  const spies = [
    vi.spyOn(console, 'log').mockImplementation(() => undefined),
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'error').mockImplementation(() => undefined),
  ];
  return () => spies.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call[0])));
}

describe('webPort: searching', () => {
  it('counts each search against the share first, and reads the providers’ state once', async () => {
    const logged = logs();
    const wikipedia = provider('wikipedia', finds('Rash'));
    const { state, reads, reports } = store();
    const claims: (number | null)[] = [];
    const port = webPort({
      providers: [wikipedia.provider],
      state,
      claim: (capacityLeft) => {
        claims.push(capacityLeft);
        return Promise.resolve(15 - claims.length);
      },
      traceId: TRACE,
      now: () => NOW,
    });

    const first = await port.search({ query: QUERY, maxResults: 5 }, signal);
    const second = await port.search({ query: 'rash treatment', maxResults: 5 }, signal);

    expect(first).toMatchObject({ ok: true, provider: 'wikipedia', results: [{ title: 'Rash' }] });
    expect(second.ok).toBe(true);
    // Wikipedia has no monthly allowance, so nothing shrinks the share.
    expect(claims).toEqual([null, null]);
    expect(reads).toEqual([TRACE]);
    // Its subrequests: the state once, then each search's claim, try and report.
    expect(port.requests?.()).toBe(1 + 3 + 3);
    expect(port.maxSearchRequests).toBe(4);
    expect(reports.map((attempts) => attempts.map((attempt) => attempt.outcome))).toEqual([
      ['ok'],
      ['ok'],
    ]);
    const lines = logged();
    expect(lines.filter((line) => line.includes('"web_search"'))).toHaveLength(2);
    expect(lines.find((line) => line.includes('"web_search"'))).toContain('"left":14');
    // What the user searched for may say something about them: it is never logged.
    expect(lines.join('\n')).not.toContain('rash');
  });

  it('shrinks the share once the month’s searches run low', async () => {
    logs();
    const tavily = provider('tavily', () => Promise.reject(new Error('not used')));
    const wikipedia = provider('wikipedia', finds('Moon'));
    // All of Tavily's usable searches for the month are spent, halfway through it.
    const { state } = store(new Map([['tavily', reading('tavily', 980)]]));
    const claims: (number | null)[] = [];
    const port = webPort({
      providers: [tavily.provider, wikipedia.provider],
      state,
      claim: (capacityLeft) => {
        claims.push(capacityLeft);
        return Promise.resolve(2);
      },
      traceId: TRACE,
      now: () => NOW,
    });

    const found = await port.search({ query: 'moon', maxResults: 5 }, signal);

    expect(claims).toEqual([0]);
    expect(found).toMatchObject({ ok: true, provider: 'wikipedia' });
    expect(tavily.calls).toEqual([]);
  });

  it('asks no provider once the user’s searches for today are used up', async () => {
    const logged = logs();
    const wikipedia = provider('wikipedia', finds('Moon'));
    const { state, reports } = store();
    const port = webPort({
      providers: [wikipedia.provider],
      state,
      claim: () => Promise.resolve('limit'),
      traceId: TRACE,
    });

    const found = await port.search({ query: QUERY, maxResults: 5 }, signal);

    expect(found).toEqual({ ok: false, reason: 'share_used' });
    expect(wikipedia.calls).toEqual([]);
    expect(reports).toEqual([]);
    // The state and the claim: no try, and nothing to report.
    expect(port.requests?.()).toBe(2);
    expect(logged().find((line) => line.includes('"web_search"'))).toContain('"share_used"');
  });

  it('searches nothing when the search can’t be counted', async () => {
    const logged = logs();
    const wikipedia = provider('wikipedia', finds('Moon'));
    const port = webPort({
      providers: [wikipedia.provider],
      state: store().state,
      claim: () => Promise.reject(new Error('database unreachable')),
      traceId: TRACE,
    });

    const found = await port.search({ query: QUERY, maxResults: 5 }, signal);

    expect(found).toEqual({ ok: false, reason: 'unavailable' });
    expect(wikipedia.calls).toEqual([]);
    expect(logged().some((line) => line.includes('"web_search_unclaimed"'))).toBe(true);
  });

  it('says the web is unavailable when every provider fails, and reports the tries', async () => {
    const logged = logs();
    const wikipedia = provider('wikipedia', () =>
      Promise.reject(new WebSearchError('unavailable', 'Wikipedia answered 503')),
    );
    const { state, reports } = store();
    const port = webPort({
      providers: [wikipedia.provider],
      state,
      claim: () => Promise.resolve(10),
      traceId: TRACE,
    });

    const found = await port.search({ query: QUERY, maxResults: 5 }, signal);

    expect(found).toEqual({ ok: false, reason: 'unavailable' });
    expect(reports.flat().map((attempt) => [attempt.provider, attempt.outcome])).toEqual([
      ['wikipedia', 'failed'],
    ]);
    expect(port.requests?.()).toBe(4);
    const line = logged().find((entry) => entry.includes('"web_search"'));
    expect(line).toContain('"level":"warn"');
    expect(line).toContain('wikipedia:failed');
  });
});

describe('webPort: reading', () => {
  const PAGE = 'https://example.org/tides?ref=home';
  const article =
    '<!doctype html><html lang="en"><head><title>Tides</title></head><body><main><p>' +
    'Tides rise and fall twice a day, pulled by the Moon and, less, by the Sun. '.repeat(4) +
    '</p></main></body></html>';

  it('reads a page once a request, however often it is asked for', async () => {
    const logged = logs();
    const requests = interceptFetch(
      () => new Response(article, { headers: { 'content-type': 'text/html' } }),
    );
    const port = webPort({
      providers: [],
      state: store().state,
      claim: () => Promise.reject(new Error('not used')),
      traceId: TRACE,
    });

    const [first, again] = await Promise.all([port.read(PAGE, signal), port.read(PAGE, signal)]);
    const later = await port.read(PAGE, signal);

    expect(first.title).toBe('Tides');
    expect(again).toBe(first);
    expect(later).toBe(first);
    expect(requests).toHaveLength(1);
    expect(port.requests?.()).toBe(1);
    const lines = logged().filter((line) => line.includes('"web_page"'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"site":"example.org"');
    // Which page was read is the user's business: only its site is logged.
    expect(lines[0]).not.toContain('tides');
  });

  it('tries a page that failed again when asked, and logs only its site and status', async () => {
    const logged = logs();
    let answers = 0;
    const requests = interceptFetch(() => {
      answers += 1;
      return answers === 1
        ? new Response('Not found', { status: 404 })
        : new Response(article, { headers: { 'content-type': 'text/html' } });
    });
    const port = webPort({
      providers: [],
      state: store().state,
      claim: () => Promise.reject(new Error('not used')),
      traceId: TRACE,
    });

    await expect(port.read(PAGE, signal)).rejects.toMatchObject({ code: 'status', status: 404 });
    const page = await port.read(PAGE, signal);

    expect(page.title).toBe('Tides');
    expect(requests).toHaveLength(2);
    // A request that failed was still made.
    expect(port.requests?.()).toBe(2);
    const failed = logged().find((line) => line.includes('"web_page"'));
    expect(failed).toContain('"outcome":"status"');
    expect(failed).toContain('"status":404');
    expect(failed).not.toContain('tides');
  });

  it('logs a page that leads to a private address as a warning', async () => {
    const logged = logs();
    const requests = interceptFetch(() => new Response('never'));
    const port = webPort({
      providers: [],
      state: store().state,
      claim: () => Promise.reject(new Error('not used')),
      traceId: TRACE,
    });

    await expect(port.read('http://127.0.0.1/admin', signal)).rejects.toMatchObject({
      code: 'blocked',
    });

    expect(requests).toHaveLength(0);
    expect(port.requests?.()).toBe(0);
    const line = logged().find((entry) => entry.includes('"web_page"'));
    expect(line).toContain('"level":"warn"');
    expect(line).toContain('"outcome":"blocked"');
  });
});

describe('webAccess', () => {
  const settings = (vars: Partial<Cloudflare.Env>) => ({ ...env(), ...vars }) as Cloudflare.Env;
  const env = (): Partial<Cloudflare.Env> => ({
    ENVIRONMENT: 'test',
    TAVILY_API_KEY: '',
    EXA_API_KEY: '',
    FIRECRAWL_API_KEY: '',
    WEB_SEARCH: '',
  });

  it('searches with the providers set up, and fetches pages from the network', () => {
    const access = webAccess(settings({ TAVILY_API_KEY: 'tvly-test' }));
    expect(access.providers.map((one) => one.id)).toEqual(['tavily', 'wikipedia']);
    expect(access.fetcher).toBeUndefined();
  });

  it('swaps in the offline stand-ins in tests, and refuses them in production', async () => {
    const access = webAccess(settings({ WEB_SEARCH: 'scripted', TAVILY_API_KEY: 'tvly-test' }));
    const found = await access.providers[0]?.search({ query: 'tides', maxResults: 5 }, signal);
    expect(found?.results.map((result) => result.url)).toEqual([
      'https://example.org/tides',
      'https://example.org/moon',
    ]);
    // The real reader reads the stand-in pages: guarded, cleaned, the site left off the title.
    const { page } = await readWebPage('https://example.org/tides', {
      signal,
      fetcher: access.fetcher,
    });
    expect(page.title).toBe('Tides');
    expect(page.passages[0]?.content).toContain('pull of the Moon');
    expect(page.passages.map((passage) => passage.content).join(' ')).not.toContain('Home');
    await expect(
      readWebPage('https://example.org/elsewhere', { signal, fetcher: access.fetcher }),
    ).rejects.toMatchObject({ code: 'status', status: 404 });

    expect(() =>
      webAccess(settings({ WEB_SEARCH: 'scripted', ENVIRONMENT: 'production' })),
    ).toThrow('WEB_SEARCH=scripted is refused outside development and tests');
  });
});
