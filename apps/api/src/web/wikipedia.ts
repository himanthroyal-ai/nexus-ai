import type { WebSearchProvider } from '@nexus/core';
import { z } from 'zod';
import { readAnswer, send, statusError, USER_AGENT } from './http';

/**
 * The Wikipedias a search may use, by ISO 639-1 code. The code becomes part of the host name, so
 * only these are ever asked; any other language searches the English one.
 */
const LANGUAGES: ReadonlySet<string> = new Set(
  (
    'en hi bn ta te mr gu kn ml pa ur or as ne si es fr de it pt nl sv da no fi pl cs ru uk ' +
    'tr el ro hu ar fa he ja zh ko id ms vi th'
  ).split(' '),
);

const AnswerSchema = z.object({
  pages: z.array(
    z.object({
      key: z.string().min(1),
      title: z.string(),
      excerpt: z.string().nullish(),
      description: z.string().nullish(),
    }),
  ),
});

/** A page's address from its key ("AC/DC", "Washington,_D.C."), as Wikipedia writes them. */
function pageUrl(language: string, key: string): string {
  const path = encodeURIComponent(key)
    .replace(/%2F/gi, '/')
    .replace(/%3A/gi, ':')
    .replace(/%2C/gi, ',');
  return `https://${language}.wikipedia.org/wiki/${path}`;
}

/**
 * Wikipedia's page search, the last resort (FREE_TIER_MATRIX §3): no key and no allowance, only
 * a rate (200 requests a minute for a client that names itself). Its text is CC BY-SA 4.0, so an
 * answer must link to the page, which every citation does. Excerpts mark the matching words with
 * `<span class="searchmatch">`; cleaning removes the tags.
 */
export function wikipediaSearch(): WebSearchProvider {
  return {
    id: 'wikipedia',
    async search(request, signal) {
      const language =
        request.language !== undefined && LANGUAGES.has(request.language) ? request.language : 'en';
      const url = new URL(`https://${language}.wikipedia.org/w/rest.php/v1/search/page`);
      url.searchParams.set('q', request.query);
      url.searchParams.set('limit', String(request.maxResults));
      const response = await send(
        'Wikipedia',
        url.href,
        { headers: { 'user-agent': USER_AGENT, accept: 'application/json' } },
        signal,
      );
      if (!response.ok) throw await statusError('Wikipedia', response);
      const answer = await readAnswer('Wikipedia', response, AnswerSchema, signal);
      return {
        results: answer.pages.map((page) => ({
          url: pageUrl(language, page.key),
          title: page.title,
          snippet: [page.description, page.excerpt].filter(Boolean).join(' — '),
        })),
        cost: 1,
      };
    },
  };
}
