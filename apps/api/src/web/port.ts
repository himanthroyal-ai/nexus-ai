import {
  isWebPageError,
  searchCapacityLeft,
  searchWeb,
  siteOf,
  type WebPage,
  type WebPort,
  type WebSearchProvider,
} from '@nexus/core';
import { log, serializeError } from '../log';
import { readWebPage } from './page';
import type { SearchReadings, SearchStateStore } from './state';

export interface WebPortOptions {
  /** The search providers set up here (`webSearchProviders`). */
  readonly providers: readonly WebSearchProvider[];
  /** Where a search reads the providers' state, and reports its tries. */
  readonly state: SearchStateStore;
  /**
   * Counts a search against the user's daily share as it starts: the searches left, or `limit`
   * when none was (`claim_web_search`). Given how the month's allowance is holding up.
   */
  readonly claim: (capacityLeft: number | null) => Promise<number | 'limit'>;
  readonly traceId: string;
  readonly now?: (() => number) | undefined;
  /** Where pages are fetched (`webAccess`): the network, unless tests serve their own. */
  readonly fetcher?: typeof fetch | undefined;
}

/**
 * The web as one request's tools reach it (core agent/web.ts). A search goes through the chain
 * of providers once the user's daily share allows it; the providers' state is read at the
 * request's first search. A page is read through the guarded fetch (page.ts), once a request
 * however often the model asks for it. Each subrequest is counted as it is made, for a research
 * run's budget. The logs name sites, never addresses or queries, which may say something of the
 * user.
 */
export function webPort(options: WebPortOptions): WebPort {
  const now = options.now ?? Date.now;
  const { traceId } = options;
  let readings: Promise<SearchReadings> | undefined;
  const pages = new Map<string, Promise<WebPage>>();
  let requests = 0;

  return {
    // Reading the state, the claim, a try at each provider, and the report.
    maxSearchRequests: 3 + options.providers.length,
    requests: () => requests,

    async search(request, signal) {
      if (readings === undefined) {
        requests += 1;
        readings = options.state.read(traceId);
      }
      const state = await readings;
      const capacityLeft = searchCapacityLeft(
        options.providers.map((provider) => provider.id),
        state,
        now(),
      );
      let left: number | 'limit';
      requests += 1;
      try {
        left = await options.claim(capacityLeft);
      } catch (error) {
        log('error', 'web_search_unclaimed', { traceId, error: serializeError(error) });
        return { ok: false, reason: 'unavailable' };
      }
      if (left === 'limit') {
        log('info', 'web_search', { traceId, outcome: 'share_used', capacityLeft });
        return { ok: false, reason: 'share_used' };
      }
      const started = now();
      const outcome = await searchWeb(request, options.providers, state, { signal, now });
      // A try that was stopped isn't among the attempts, though it was sent.
      requests += outcome.attempts.length + (!outcome.ok && outcome.reason === 'cancelled' ? 1 : 0);
      if (outcome.attempts.length > 0) requests += 1;
      await options.state.report(outcome.attempts, traceId);
      log(outcome.ok || outcome.reason === 'cancelled' ? 'info' : 'warn', 'web_search', {
        traceId,
        outcome: outcome.ok ? 'ok' : outcome.reason,
        ...(outcome.ok && { provider: outcome.provider, results: outcome.results.length }),
        tries: outcome.attempts.map((attempt) => `${attempt.provider}:${attempt.outcome}`),
        ...(request.freshness !== undefined && { freshness: request.freshness }),
        ms: now() - started,
        left,
      });
      return outcome.ok
        ? { ok: true, provider: outcome.provider, results: outcome.results }
        : { ok: false, reason: 'unavailable' };
    },

    read(url, signal) {
      const known = pages.get(url);
      if (known) return known;
      const started = now();
      const reading = readWebPage(url, {
        signal,
        now,
        fetcher: options.fetcher,
        onRequest: () => {
          requests += 1;
        },
      }).then(
        ({ page, requests }) => {
          log('info', 'web_page', {
            traceId,
            site: page.site,
            outcome: 'ok',
            requests,
            passages: page.passages.length,
            flagged: page.flaggedPassages,
            truncated: page.truncated,
            ms: now() - started,
          });
          return page;
        },
        (error: unknown) => {
          pages.delete(url);
          const code = isWebPageError(error) ? error.code : 'failed';
          // A page that led to a private address is a security event (SECURITY §7).
          log(code === 'blocked' ? 'warn' : 'info', 'web_page', {
            traceId,
            site: siteOf(url),
            outcome: code,
            ...(isWebPageError(error) && error.status !== undefined && { status: error.status }),
            ...(isWebPageError(error) &&
              error.refusal !== undefined && {
                refusal: error.refusal,
              }),
            ms: now() - started,
          });
          throw error;
        },
      );
      pages.set(url, reading);
      return reading;
    },
  };
}
