/**
 * One web search through the chain of providers (ARCHITECTURE §9, Research): Tavily, then Exa,
 * then Firecrawl, then Wikipedia, skipping any that isn't set up, is resting after failures, is
 * refusing us, or has too little of this month's allowance left. Each try gets its own time
 * limit. What every try did is returned, for the ModelCoordinator to count (providers.ts).
 */
import {
  SEARCH_PROVIDERS,
  searchProviderUsable,
  type SearchAttempt,
  type SearchAttemptOutcome,
  type SearchProviderReading,
} from './providers';
import {
  cleanResults,
  isWebSearchError,
  type SearchProviderId,
  type WebSearchErrorCode,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
} from './search';

/** How long one provider has to answer before the next is tried. */
export const SEARCH_TIMEOUT_MS = 8_000;

export type WebSearchOutcome =
  | {
      readonly ok: true;
      readonly provider: SearchProviderId;
      readonly results: readonly WebSearchResult[];
      readonly attempts: readonly SearchAttempt[];
    }
  | {
      readonly ok: false;
      /**
       * `unavailable`: no provider could be tried; `failed`: every one tried failed;
       * `cancelled`: the caller aborted.
       */
      readonly reason: 'unavailable' | 'failed' | 'cancelled';
      readonly attempts: readonly SearchAttempt[];
    };

export interface SearchWebOptions {
  readonly signal: AbortSignal;
  readonly now?: (() => number) | undefined;
  readonly timeoutMs?: number | undefined;
}

/** Whether the caller gave up: read through a call, since an await can change it. */
function aborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** What a failed try counts as. */
function outcomeOf(code: WebSearchErrorCode): SearchAttemptOutcome {
  switch (code) {
    case 'rate_limited':
      return 'rate_limited';
    case 'exhausted':
      return 'exhausted';
    case 'invalid_request':
      return 'refused';
    default:
      return 'failed';
  }
}

/**
 * Searches with the first provider that answers. `providers` are those set up; `readings` their
 * state when the turn began (a provider without one counts as healthy and unused).
 */
export async function searchWeb(
  request: WebSearchRequest,
  providers: readonly WebSearchProvider[],
  readings: ReadonlyMap<SearchProviderId, SearchProviderReading>,
  options: SearchWebOptions,
): Promise<WebSearchOutcome> {
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const attempts: SearchAttempt[] = [];
  const chain = SEARCH_PROVIDERS.flatMap((info) => {
    const provider = providers.find((entry) => entry.id === info.id);
    return provider && searchProviderUsable(info, readings.get(info.id), now())
      ? [{ info, provider }]
      : [];
  });

  for (const { info, provider } of chain) {
    if (aborted(options.signal)) return { ok: false, reason: 'cancelled', attempts };
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const answer = await provider.search(request, AbortSignal.any([options.signal, timeout]));
      const results = cleanResults(answer.results, request.maxResults, now());
      attempts.push({
        provider: info.id,
        outcome: 'ok',
        at: now(),
        cost: answer.cost ?? info.searchCost,
      });
      return { ok: true, provider: info.id, results, attempts };
    } catch (error) {
      if (aborted(options.signal)) return { ok: false, reason: 'cancelled', attempts };
      const code: WebSearchErrorCode = timeout.aborted
        ? 'timeout'
        : isWebSearchError(error)
          ? error.code
          : 'unavailable';
      const retryAfterMs = isWebSearchError(error) ? error.retryAfterMs : undefined;
      attempts.push({
        provider: info.id,
        outcome: outcomeOf(code),
        at: now(),
        ...(retryAfterMs !== undefined && { retryAfterMs }),
      });
    }
  }
  return { ok: false, reason: chain.length === 0 ? 'unavailable' : 'failed', attempts };
}
