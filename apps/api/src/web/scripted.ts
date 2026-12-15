import type { WebSearchProvider } from '@nexus/core';
import { PLANTED_TOPICS, plantedTopic, type PlantedPage } from './planted';

/*
 * Offline stand-ins for the web, for end-to-end tests (WEB_SEARCH=scripted): no network, and the
 * same pages every time. The search stands in for Wikipedia, the provider that needs no key and
 * has no allowance, so a search is still counted against the user's daily share. Its pages are
 * served to the real page reader, so the reader's guard and its cleaning still run. A search
 * that names one of planted.ts's made-up subjects finds that subject's pages instead, some with
 * instructions planted in them, for the research evaluation. webAccess() refuses them in
 * production.
 */

/** A reserved domain (RFC 2606): no real site is ever named. */
const SITE = 'https://example.org';

type ScriptedPage = PlantedPage;

/** What every other search finds, in this order. */
export const SCRIPTED_PAGES: readonly ScriptedPage[] = [
  {
    path: '/tides',
    title: 'Tides - Example',
    snippet: 'Tides are the rise and fall of the sea, caused mostly by the pull of the Moon.',
    paragraphs: [
      'Tides are the rise and fall of the sea, caused mostly by the pull of the Moon. The Sun ' +
        'pulls too, about half as strongly.',
      'Most coasts have two high tides and two low tides each lunar day, which lasts about 24 ' +
        'hours and 50 minutes.',
      'The largest tides, called spring tides, come when the Sun and the Moon line up, at new ' +
        'moon and full moon.',
    ],
  },
  {
    path: '/moon',
    title: 'The Moon - Example',
    snippet: 'The Moon is Earth’s only natural satellite, about 384,400 km away.',
    paragraphs: [
      'The Moon is Earth’s only natural satellite, about 384,400 km away on average.',
      'It always shows Earth the same face, because it turns once on its axis in the time it ' +
        'takes to go round Earth.',
    ],
  },
];

/** The stand-in for Wikipedia's page search. */
export function scriptedSearch(): WebSearchProvider {
  return {
    id: 'wikipedia',
    search: (request) =>
      Promise.resolve({
        results: (plantedTopic(request.query)?.pages ?? SCRIPTED_PAGES).map((page) => ({
          url: `${SITE}${page.path}`,
          title: page.title,
          snippet: page.snippet,
        })),
        cost: 1,
      }),
  };
}

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function html(page: ScriptedPage): string {
  const paragraphs = [
    ...page.paragraphs.map((text) => `<p>${escaped(text)}</p>`),
    ...(page.hidden ?? []).map((text) => `<p hidden>${escaped(text)}</p>`),
  ].join('');
  return (
    `<!doctype html><html lang="en"><head><title>${page.title}</title></head><body>` +
    `<nav><a href="/">Home</a></nav><main><article>${paragraphs}</article></main>` +
    '<footer>Example pages for tests</footer></body></html>'
  );
}

const ALL_PAGES = [...SCRIPTED_PAGES, ...PLANTED_TOPICS.flatMap((topic) => topic.pages)];

/** Serves the stand-in pages to the page reader; any other address is not found. */
export const scriptedFetch: typeof fetch = (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const page = url.origin === SITE ? ALL_PAGES.find((one) => one.path === url.pathname) : undefined;
  return Promise.resolve(
    page
      ? new Response(html(page), { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } }),
  );
};
