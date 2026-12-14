import type { WebSearchProvider } from '@nexus/core';
import { z } from 'zod';
import { readAnswer, send, statusError } from './http';

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';

const AnswerSchema = z.object({
  results: z.array(
    z.object({
      url: z.string(),
      title: z.string().nullish(),
      content: z.string().nullish(),
      published_date: z.string().nullish(),
    }),
  ),
  usage: z.object({ credits: z.number().nonnegative() }).nullish(),
});

/**
 * Tavily's search, the chain's first provider (FREE_TIER_MATRIX §3). A basic search costs one of
 * the month's 1,000 free credits. Nothing that costs more is asked for: no generated answer, no
 * page text, no images, and never `auto_parameters`, which may pick the 2-credit depth. 432 and
 * 433 mean the allowance is used up.
 */
export function tavilySearch(apiKey: string): WebSearchProvider {
  return {
    id: 'tavily',
    async search(request, signal) {
      const response = await send(
        'Tavily',
        TAVILY_SEARCH_URL,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            query: request.query,
            search_depth: 'basic',
            topic: 'general',
            max_results: request.maxResults,
            include_answer: false,
            include_raw_content: false,
            include_images: false,
            include_published_date: true,
            include_usage: true,
            auto_parameters: false,
            ...(request.freshness && { time_range: request.freshness }),
          }),
        },
        signal,
      );
      if (!response.ok) throw await statusError('Tavily', response, [432, 433]);
      const answer = await readAnswer('Tavily', response, AnswerSchema, signal);
      return {
        results: answer.results.map((result) => ({
          url: result.url,
          title: result.title,
          snippet: result.content,
          publishedAt: result.published_date,
        })),
        ...(answer.usage && { cost: answer.usage.credits }),
      };
    },
  };
}
