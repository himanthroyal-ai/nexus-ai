/**
 * Web search (ARCHITECTURE §9, Research): what a search asks, what a provider answers, and the
 * results as the rest of the app sees them. Titles and snippets are written by whoever made the
 * page, so they are untrusted text, cleaned like a document's (SECURITY §6.2) before anything
 * else reads them. Providers live in `apps/api/src/web`; the order they are tried in is chain.ts.
 */
import { graphemes } from '../conversation/text';
import { decodeHtmlEntities } from '../rag/entities';
import { normalizeUntrusted, normalizeUntrustedLine } from '../rag/normalize';
import { canonicalUrl, siteOf, titleWithoutSite, urlKey } from './url';

export const SEARCH_PROVIDER_IDS = ['tavily', 'exa', 'firecrawl', 'wikipedia'] as const;
export type SearchProviderId = (typeof SEARCH_PROVIDER_IDS)[number];

export function isSearchProviderId(value: unknown): value is SearchProviderId {
  return typeof value === 'string' && (SEARCH_PROVIDER_IDS as readonly string[]).includes(value);
}

/** Longer queries are cut: every provider caps them (Firecrawl at 500 characters). */
export const MAX_QUERY_CHARS = 400;
/** The most results one search returns: each one costs prompt room. */
export const MAX_SEARCH_RESULTS = 10;
/** A result's title and snippet are cut to these lengths, in characters. */
export const MAX_TITLE_CHARS = 200;
export const MAX_SNIPPET_CHARS = 500;

/** Only pages published within this period, where the provider can tell. */
export type SearchFreshness = 'day' | 'week' | 'month' | 'year';

export interface WebSearchRequest {
  /** What to search for, cleaned (`cleanQuery`). */
  readonly query: string;
  /** How many results to ask for, 1 to MAX_SEARCH_RESULTS. */
  readonly maxResults: number;
  readonly freshness?: SearchFreshness | undefined;
  /** An ISO 639-1 code, for a provider that searches one language at a time (Wikipedia). */
  readonly language?: string | undefined;
}

/** One result as a provider gives it, before cleaning. */
export interface RawSearchResult {
  readonly url: string;
  readonly title?: string | null | undefined;
  readonly snippet?: string | null | undefined;
  /** When the page was published, in any form `Date.parse` reads. */
  readonly publishedAt?: string | null | undefined;
}

/** What a provider answered. */
export interface ProviderSearchAnswer {
  readonly results: readonly RawSearchResult[];
  /** What the search used of the provider's monthly allowance, in its unit, when it said. */
  readonly cost?: number | undefined;
}

/**
 * A search provider (Tavily, Exa, Firecrawl, Wikipedia). `search` rejects with a
 * WebSearchError when the provider said why it failed; aborting `signal` must end the request.
 */
export interface WebSearchProvider {
  readonly id: SearchProviderId;
  search(request: WebSearchRequest, signal: AbortSignal): Promise<ProviderSearchAnswer>;
}

/** One result as the app uses it. */
export interface WebSearchResult {
  /** The canonical address (url.ts). */
  readonly url: string;
  /** The site, as people name it: "example.com". */
  readonly site: string;
  /** One line; the site when the page gave none. */
  readonly title: string;
  /** What the provider quoted from the page; may be empty. */
  readonly snippet: string;
  /** The day it was published, `YYYY-MM-DD`, when known. */
  readonly publishedAt?: string | undefined;
}

export type WebSearchErrorCode =
  /** Too many requests; wait `retryAfterMs`. */
  | 'rate_limited'
  /** This month's free allowance is used up. */
  | 'exhausted'
  /** Network failure, 5xx or overload. */
  | 'unavailable'
  /** No answer in time. */
  | 'timeout'
  /** The provider refused the request as invalid: our bug, or a query it won't take. */
  | 'invalid_request'
  /** Missing or rejected API key: a configuration problem. */
  | 'unauthorized'
  /** An answer we can't read. */
  | 'bad_response'
  /** The caller aborted. */
  | 'cancelled';

/** A failed search. `message` is for logs only. */
export class WebSearchError extends Error {
  override readonly name = 'WebSearchError';
  readonly code: WebSearchErrorCode;
  /** For `rate_limited`: how long the provider asked us to wait. */
  readonly retryAfterMs: number | undefined;
  /** The provider's HTTP status, when there was one. */
  readonly status: number | undefined;

  constructor(
    code: WebSearchErrorCode,
    message: string,
    options?: { status?: number | undefined; retryAfterMs?: number | undefined; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.retryAfterMs = options?.retryAfterMs;
    this.status = options?.status;
  }
}

export function isWebSearchError(error: unknown): error is WebSearchError {
  return error instanceof WebSearchError;
}

/** `text` cut to `max` characters as a reader counts them, ending with `ellipsis` when cut. */
export function cutTo(text: string, max: number, ellipsis = '…'): string {
  if (text.length <= max) return text;
  const parts = graphemes(text);
  if (parts.length <= max) return text;
  const kept = parts
    .slice(0, max - ellipsis.length)
    .join('')
    .trimEnd();
  return `${kept}${ellipsis}`;
}

/** A tag, or a comment. Text such as "a < b" is left alone: a tag's name follows its `<`. */
const TAG = /<\/?[a-z][a-z0-9-]{0,20}(?:\s[^<>]{0,400})?\/?>|<!--[\s\S]{0,500}?-->/gi;
/** Tags inside a line of text, which vanish without a space: "Jupiter</span>'s". */
const INLINE_TAG =
  /^<\/?(?:a|abbr|b|bdi|bdo|cite|code|del|em|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)\b/i;

/**
 * Text with HTML tags removed and character references decoded: snippets arrive with markup
 * (Wikipedia marks the words that matched with `<span class="searchmatch">`).
 */
export function stripMarkup(text: string): string {
  return decodeHtmlEntities(text.replace(TAG, (tag) => (INLINE_TAG.test(tag) ? '' : ' ')));
}

/** A search query as the providers get it: one line, cleaned, at most MAX_QUERY_CHARS. */
export function cleanQuery(query: string): string {
  return cutTo(normalizeUntrustedLine(query), MAX_QUERY_CHARS, '');
}

/** The day a page was published, `YYYY-MM-DD`; undefined when unreadable or not yet past. */
export function publishedDay(value: string | null | undefined, now: number): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  // A day ahead allows for time zones; anything later, or before the web, is a wrong date.
  if (!Number.isFinite(time) || time > now + 86_400_000 || time < Date.UTC(1991, 0, 1)) {
    return undefined;
  }
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * The results to use: those with a usable address, cleaned, without duplicates, at most `max`.
 * Order is kept: providers rank their results.
 */
export function cleanResults(
  raw: readonly RawSearchResult[],
  max: number,
  now: number,
): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (results.length >= max) break;
    const url = typeof item.url === 'string' ? canonicalUrl(item.url) : undefined;
    if (!url) continue;
    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const site = siteOf(url);
    const title = titleWithoutSite(
      cutTo(normalizeUntrustedLine(stripMarkup(item.title ?? '')), MAX_TITLE_CHARS),
      site,
    );
    const snippet = cutTo(
      normalizeUntrusted(stripMarkup(item.snippet ?? ''))
        .replace(/\s+/gu, ' ')
        .trim(),
      MAX_SNIPPET_CHARS,
    );
    const publishedAt = publishedDay(item.publishedAt, now);
    results.push({
      url,
      site,
      title: title === '' ? site : title,
      snippet,
      ...(publishedAt && { publishedAt }),
    });
  }
  return results;
}
