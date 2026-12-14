/**
 * The search providers, in the order they are tried, and their free allowances (FREE_TIER_MATRIX
 * §3). Every allowance renews monthly and stops rather than bills; still, the chain moves on
 * before a provider runs dry. Its use is counted per calendar month (UTC) by the
 * ModelCoordinator, from what each provider says a search cost. A provider that fails gets the
 * models' circuit breaker (health.ts); one that refuses us waits until it said, or, when its
 * allowance ran out, for half a day.
 */
import { EMPTY_RECORD, readHealth, recordCall, type ModelRecord } from '../models/health';
import type { ModelHealth } from '../models/router';
import type { SearchProviderId } from './search';

export interface SearchProviderInfo {
  readonly id: SearchProviderId;
  readonly name: string;
  /** The Worker setting that holds its API key; none for a provider that needs no key. */
  readonly keyName?: 'TAVILY_API_KEY' | 'EXA_API_KEY' | 'FIRECRAWL_API_KEY' | undefined;
  /** The free allowance per calendar month, in `unit`; none when there is no allowance. */
  readonly monthlyAllowance?: number | undefined;
  readonly unit: 'credits' | 'dollars' | 'requests';
  /** What one search costs, in `unit`, when the provider doesn't say. */
  readonly searchCost: number;
}

export const SEARCH_PROVIDERS: readonly SearchProviderInfo[] = [
  // A basic search is 1 credit, of 1,000 a month.
  {
    id: 'tavily',
    name: 'Tavily',
    keyName: 'TAVILY_API_KEY',
    monthlyAllowance: 1_000,
    unit: 'credits',
    searchCost: 1,
  },
  // $10 a month: a Lite search is $0.004, and each result's highlights $0.001.
  {
    id: 'exa',
    name: 'Exa',
    keyName: 'EXA_API_KEY',
    monthlyAllowance: 10,
    unit: 'dollars',
    searchCost: 0.009,
  },
  // 1,000 credits a month: a search of up to 10 results is 2.
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    keyName: 'FIRECRAWL_API_KEY',
    monthlyAllowance: 1_000,
    unit: 'credits',
    searchCost: 2,
  },
  // No key and no allowance, only a rate (200 requests a minute).
  { id: 'wikipedia', name: 'Wikipedia', unit: 'requests', searchCost: 1 },
];

export function searchProviderInfo(id: SearchProviderId): SearchProviderInfo {
  const info = SEARCH_PROVIDERS.find((provider) => provider.id === id);
  if (!info) throw new Error(`Unknown search provider: ${id}`);
  return info;
}

export const SEARCH_QUOTA = {
  /** The share of a monthly allowance kept back, for searches counted late or lost. */
  reserveShare: 0.02,
  /** How long a provider whose allowance ran out waits before it is tried again. */
  exhaustedHoldMs: 12 * 3_600_000,
} as const;

/** A provider's use this month, as the coordinator keeps it: plain data. */
export interface SearchUsageRecord {
  /** The calendar month (UTC) counted, "2026-12". */
  readonly month: string;
  /** What was used of the allowance, in the provider's unit. */
  readonly used: number;
}

/** The calendar month (UTC) of `at`: "2026-12". */
export function monthOf(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}

/** What was used this month: nothing once the month on the record has passed. */
export function usedThisMonth(record: SearchUsageRecord | undefined, now: number): number {
  return record?.month === monthOf(now) ? record.used : 0;
}

/** One provider's state, as a search reads it. */
export interface SearchProviderReading {
  readonly id: SearchProviderId;
  readonly health: ModelHealth;
  /** Used of this month's allowance, in the provider's unit. */
  readonly used: number;
  /** The provider refuses us until then: a rate limit, or its allowance ran out. */
  readonly heldUntil?: number | undefined;
}

/**
 * A provider's state at `now`, and its health record to keep: a breaker ready for its probe hands
 * the probe to this reading (health.ts).
 */
export function readSearchProvider(
  id: SearchProviderId,
  health: ModelRecord | undefined,
  usage: SearchUsageRecord | undefined,
  now: number,
): { readonly reading: SearchProviderReading; readonly record: ModelRecord | undefined } {
  const read = health ? readHealth(health, now) : undefined;
  const heldUntil =
    health?.limitedUntil !== undefined && health.limitedUntil > now
      ? health.limitedUntil
      : undefined;
  return {
    reading: {
      id,
      health: read?.health ?? { breaker: 'closed' },
      used: usedThisMonth(usage, now),
      ...(heldUntil !== undefined && { heldUntil }),
    },
    record: read?.record,
  };
}

/** Whether a search may try the provider now: closed or probing, not held, allowance left. */
export function searchProviderUsable(
  info: SearchProviderInfo,
  reading: SearchProviderReading | undefined,
  now: number,
): boolean {
  if (reading?.health.breaker === 'open') return false;
  if (reading?.heldUntil !== undefined && reading.heldUntil > now) return false;
  if (info.monthlyAllowance === undefined) return true;
  const left = info.monthlyAllowance * (1 - SEARCH_QUOTA.reserveShare) - (reading?.used ?? 0);
  return left >= info.searchCost;
}

/**
 * What one try of a provider did. `refused`: the provider called the request invalid, which says
 * nothing of its health.
 */
export type SearchAttemptOutcome = 'ok' | 'failed' | 'rate_limited' | 'exhausted' | 'refused';

export interface SearchAttempt {
  readonly provider: SearchProviderId;
  readonly outcome: SearchAttemptOutcome;
  /** When the try ended, epoch milliseconds. */
  readonly at: number;
  /** For `ok`: what the search used of the allowance, in the provider's unit. */
  readonly cost?: number | undefined;
  /** For `rate_limited`: how long the provider asked us to wait. */
  readonly retryAfterMs?: number | undefined;
}

/** The records a set of tries changed. */
export interface SearchRecords {
  readonly health: Map<string, ModelRecord>;
  readonly usage: Map<string, SearchUsageRecord>;
}

/** Applies tries to the providers' records, and returns the records that changed. */
export function applySearchAttempts(
  records: {
    readonly health: ReadonlyMap<string, ModelRecord>;
    readonly usage: ReadonlyMap<string, SearchUsageRecord>;
  },
  attempts: readonly SearchAttempt[],
): SearchRecords {
  const health = new Map<string, ModelRecord>();
  const usage = new Map<string, SearchUsageRecord>();
  for (const attempt of attempts) {
    const id = attempt.provider;
    const record = health.get(id) ?? records.health.get(id) ?? EMPTY_RECORD;
    switch (attempt.outcome) {
      case 'ok': {
        health.set(id, recordCall(record, { model: id, outcome: 'ok', at: attempt.at }));
        const month = monthOf(attempt.at);
        const before = usage.get(id) ?? records.usage.get(id);
        const used = before?.month === month ? before.used : 0;
        const cost = Math.max(0, attempt.cost ?? searchProviderInfo(id).searchCost);
        usage.set(id, { month, used: used + cost });
        break;
      }
      case 'failed':
        health.set(id, recordCall(record, { model: id, outcome: 'failed', at: attempt.at }));
        break;
      case 'rate_limited':
      case 'exhausted': {
        const wait =
          attempt.outcome === 'exhausted'
            ? Math.max(attempt.retryAfterMs ?? 0, SEARCH_QUOTA.exhaustedHoldMs)
            : attempt.retryAfterMs;
        health.set(
          id,
          recordCall(record, {
            model: id,
            outcome: 'rate_limited',
            at: attempt.at,
            ...(wait !== undefined && { retryAfterMs: wait }),
          }),
        );
        break;
      }
      case 'refused':
        break;
    }
  }
  return { health, usage };
}

/** The share of the calendar month (UTC) still to come at `now`: a whole day at the least. */
function monthLeft(now: number): number {
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const day = 86_400_000;
  return Math.max(end - now, day) / (end - start);
}

/**
 * How the month's search allowance is holding up, for each person's daily share of searches
 * (FREE_TIER_MATRIX §5, `claim_web_search`): the share of the searches the set-up providers
 * allow this month that is left, against the share of the month that is left, from 0 to 1. One
 * at the least keeps the full share; less shrinks it. Null when no provider with an allowance
 * is set up: Wikipedia has none, so nothing shrinks.
 */
export function searchCapacityLeft(
  setUp: readonly SearchProviderId[],
  readings: ReadonlyMap<SearchProviderId, SearchProviderReading>,
  now: number,
): number | null {
  let searches = 0;
  let left = 0;
  for (const info of SEARCH_PROVIDERS) {
    if (info.monthlyAllowance === undefined || !setUp.includes(info.id)) continue;
    const usable = info.monthlyAllowance * (1 - SEARCH_QUOTA.reserveShare);
    searches += usable / info.searchCost;
    left += Math.max(0, usable - (readings.get(info.id)?.used ?? 0)) / info.searchCost;
  }
  if (searches === 0) return null;
  return Math.min(1, left / searches / monthLeft(now));
}
