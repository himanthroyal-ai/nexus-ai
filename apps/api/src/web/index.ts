import type { WebSearchProvider } from '@nexus/core';
import { exaSearch } from './exa';
import { firecrawlSearch } from './firecrawl';
import { scriptedFetch, scriptedSearch } from './scripted';
import { tavilySearch } from './tavily';
import { wikipediaSearch } from './wikipedia';

export {
  coordinatorSearchState,
  UNTRACKED_SEARCH,
  type SearchReadings,
  type SearchStateStore,
} from './state';

/**
 * The search providers set up here: Tavily, Exa and Firecrawl by their keys, and Wikipedia,
 * which needs none. searchWeb tries them in SEARCH_PROVIDERS' order (core web/chain.ts).
 */
export function webSearchProviders(env: Cloudflare.Env): WebSearchProvider[] {
  const providers: WebSearchProvider[] = [];
  if (env.TAVILY_API_KEY) providers.push(tavilySearch(env.TAVILY_API_KEY));
  if (env.EXA_API_KEY) providers.push(exaSearch(env.EXA_API_KEY));
  if (env.FIRECRAWL_API_KEY) providers.push(firecrawlSearch(env.FIRECRAWL_API_KEY));
  providers.push(wikipediaSearch());
  return providers;
}

/** How this deployment reaches the web: where searches go, and how pages are fetched. */
export interface WebAccess {
  readonly providers: readonly WebSearchProvider[];
  /** Absent: pages are fetched from the network. */
  readonly fetcher?: typeof fetch | undefined;
}

/**
 * The search providers set up here, and the network. WEB_SEARCH=scripted swaps in the offline
 * stand-ins (scripted.ts), in development and tests only.
 */
export function webAccess(env: Cloudflare.Env): WebAccess {
  if (env.WEB_SEARCH === 'scripted') {
    if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'test') {
      // A misconfiguration, never the caller's fault: logged as a 500.
      throw new Error('WEB_SEARCH=scripted is refused outside development and tests');
    }
    return { providers: [scriptedSearch()], fetcher: scriptedFetch };
  }
  return { providers: webSearchProviders(env) };
}
export { webPort, type WebPortOptions } from './port';
