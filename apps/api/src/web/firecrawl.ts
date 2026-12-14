import { WebSearchError, type SearchFreshness, type WebSearchProvider } from '@nexus/core';
import { z } from 'zod';
import { readAnswer, send, statusError } from './http';

const FIRECRAWL_SEARCH_URL = 'https://api.firecrawl.dev/v2/search';

/** Google's time filters, which Firecrawl passes on. */
const TBS: Readonly<Record<SearchFreshness, string>> = {
  day: 'qdr:d',
  week: 'qdr:w',
  month: 'qdr:m',
  year: 'qdr:y',
};

const AnswerSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      web: z
        .array(
          z.object({
            url: z.string(),
            title: z.string().nullish(),
            description: z.string().nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
  creditsUsed: z.number().nonnegative().nullish(),
});

/**
 * Firecrawl's search, the second fallback (FREE_TIER_MATRIX §3): 1,000 free credits a month, 2
 * for each search of up to 10 results. Pages are never scraped here (no `scrapeOptions`), which
 * would cost more; reading a page is the Worker's own fetch (SECURITY §7). 402 means the credits
 * are used up.
 */
export function firecrawlSearch(apiKey: string): WebSearchProvider {
  return {
    id: 'firecrawl',
    async search(request, signal) {
      const response = await send(
        'Firecrawl',
        FIRECRAWL_SEARCH_URL,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            query: request.query,
            limit: request.maxResults,
            sources: [{ type: 'web' }],
            ignoreInvalidURLs: true,
            ...(request.freshness && { tbs: TBS[request.freshness] }),
          }),
        },
        signal,
      );
      if (!response.ok) throw await statusError('Firecrawl', response, [402]);
      const answer = await readAnswer('Firecrawl', response, AnswerSchema, signal);
      if (!answer.success) throw new WebSearchError('unavailable', 'Firecrawl: the search failed');
      return {
        results: (answer.data?.web ?? []).map((result) => ({
          url: result.url,
          title: result.title,
          snippet: result.description,
        })),
        ...(typeof answer.creditsUsed === 'number' && { cost: answer.creditsUsed }),
      };
    },
  };
}
