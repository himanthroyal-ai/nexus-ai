import type { SearchFreshness, WebSearchProvider } from '@nexus/core';
import { z } from 'zod';
import { readAnswer, send, statusError } from './http';

const EXA_SEARCH_URL = 'https://api.exa.ai/search';

const DAY_MS = 86_400_000;
const PERIOD_MS: Readonly<Record<SearchFreshness, number>> = {
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 31 * DAY_MS,
  year: 366 * DAY_MS,
};

const AnswerSchema = z.object({
  results: z.array(
    z.object({
      url: z.string(),
      title: z.string().nullish(),
      publishedDate: z.string().nullish(),
      highlights: z.array(z.string()).nullish(),
    }),
  ),
  costDollars: z.object({ total: z.number().nonnegative() }).nullish(),
});

/**
 * Exa's search, the first fallback (FREE_TIER_MATRIX §3): $10 of free credit a month. The `lite`
 * type is its cheapest ($0.004 a search), and each result's highlights add $0.001; the answer
 * says what the search cost. Lite refuses options it doesn't support with a 400, which the chain
 * takes as a refused request and moves on. 402 means the credit is used up.
 */
export function exaSearch(apiKey: string, now: () => number = Date.now): WebSearchProvider {
  return {
    id: 'exa',
    async search(request, signal) {
      const since = request.freshness && now() - PERIOD_MS[request.freshness];
      const response = await send(
        'Exa',
        EXA_SEARCH_URL,
        {
          method: 'POST',
          headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            query: request.query,
            type: 'lite',
            numResults: request.maxResults,
            contents: { highlights: true },
            ...(since !== undefined && { startPublishedDate: new Date(since).toISOString() }),
          }),
        },
        signal,
      );
      if (!response.ok) throw await statusError('Exa', response, [402]);
      const answer = await readAnswer('Exa', response, AnswerSchema, signal);
      return {
        results: answer.results.map((result) => ({
          url: result.url,
          title: result.title,
          snippet: result.highlights?.join(' … '),
          publishedAt: result.publishedDate,
        })),
        ...(answer.costDollars && { cost: answer.costDollars.total }),
      };
    },
  };
}
