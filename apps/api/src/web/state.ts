import type { SearchAttempt, SearchProviderId, SearchProviderReading } from '@nexus/core';
import { log, serializeError } from '../log';
import { COORDINATOR_NAME } from '../routing/coordinator';
import { SNAPSHOT_TIMEOUT_MS, within, WRITE_TIMEOUT_MS } from '../routing/health';
import { countedStub } from '../waits';

/** The search providers' state as a search begins: one without a reading is healthy, unused. */
export type SearchReadings = ReadonlyMap<SearchProviderId, SearchProviderReading>;

/**
 * Where a search reads the providers' state as it starts, and reports its tries as it ends
 * (ARCHITECTURE §9). Neither ever fails the search.
 */
export interface SearchStateStore {
  /** Without a reading in time, every provider counts as healthy and unused. */
  read(traceId: string): Promise<SearchReadings>;
  /** A lost report only delays a breaker, or leaves a search uncounted. */
  report(attempts: readonly SearchAttempt[], traceId: string): Promise<void>;
}

const NO_READINGS: SearchReadings = new Map();

/** For staged searches in tests: their outages must not outlast the test. */
export const UNTRACKED_SEARCH: SearchStateStore = {
  read: () => Promise.resolve(NO_READINGS),
  report: () => Promise.resolve(),
};

/** The providers' state as the ModelCoordinator keeps it, shared by every search. */
export function coordinatorSearchState(env: Cloudflare.Env): SearchStateStore {
  const coordinator = () =>
    countedStub(env.MODEL_COORDINATOR.get(env.MODEL_COORDINATOR.idFromName(COORDINATOR_NAME)));
  return {
    async read(traceId) {
      try {
        const readings = await within(coordinator().searchSnapshot(), SNAPSHOT_TIMEOUT_MS);
        return new Map(readings.map((reading) => [reading.id, reading]));
      } catch (error) {
        log('warn', 'search_health_unread', { traceId, error: serializeError(error) });
        return NO_READINGS;
      }
    },
    async report(attempts, traceId) {
      if (attempts.length === 0) return;
      try {
        await within(coordinator().reportSearch([...attempts]), WRITE_TIMEOUT_MS);
      } catch (error) {
        log('warn', 'search_health_unreported', { traceId, error: serializeError(error) });
      }
    },
  };
}
