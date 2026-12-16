import type { ModelHealth, ModelQuota, ProviderId, Reservation } from '@nexus/core';
import { log, serializeError } from '../log';
import {
  COORDINATOR_NAME,
  type CallReport,
  type CoordinatorSnapshot,
  type HeldProbe,
} from './coordinator';
import { countedStub } from '../waits';

export type { CallReport, HeldProbe } from './coordinator';

/** What the router knows of every model's health and limits when a turn begins. */
export interface HealthSnapshot {
  readonly health: ReadonlyMap<string, ModelHealth>;
  readonly quota: ReadonlyMap<string, ModelQuota>;
  /** The share of today's free allowance unused, 0 to 1: fair-share caps shrink with it. */
  readonly capacityLeft: number;
}

/** No knowledge: every model counts as healthy, with its whole allowance. */
export const NO_HEALTH: HealthSnapshot = { health: new Map(), quota: new Map(), capacityLeft: 1 };

/**
 * Where turns read every model's health and quota, reserve what each call may use as it starts,
 * and report what their calls did (ARCHITECTURE §7). None of it ever fails a turn.
 */
export interface ModelHealthStore {
  /**
   * Without a reading in time, every model counts as healthy, with its whole allowance. Only a
   * turn takes a breaker's probe: a reading that calls no model passes `{ probe: false }`.
   */
  snapshot(
    traceId: string,
    available: ReadonlySet<ProviderId>,
    options?: { readonly probe?: boolean },
  ): Promise<HealthSnapshot>;
  /** True once the reservation is recorded; false when it may not have been. */
  reserve(reservation: Reservation, traceId: string): Promise<boolean>;
  /** A lost report only delays a breaker, or leaves a call's reserve counted. */
  report(report: CallReport, traceId: string): Promise<void>;
  /**
   * Gives back the test calls a turn's snapshot took, once its calls are reported. A lost
   * release holds the model back until the hold ends, as before (known issue 16).
   */
  release(probes: readonly HeldProbe[], traceId: string): Promise<void>;
}

/** The breakers' test calls a snapshot took: the turn gives back the ones it didn't use. */
export function heldProbes(snapshot: HealthSnapshot): HeldProbe[] {
  const probes: HeldProbe[] = [];
  for (const [model, health] of snapshot.health) {
    if (health.probe !== undefined) probes.push({ model, until: health.probe });
  }
  return probes;
}

/** For the offline test models: their outages are staged, and must not outlast the test. */
export const UNTRACKED_HEALTH: ModelHealthStore = {
  snapshot: () => Promise.resolve(NO_HEALTH),
  reserve: () => Promise.resolve(true),
  report: () => Promise.resolve(),
  release: () => Promise.resolve(),
};

/**
 * How long a turn waits for the snapshot. The turn waits for it before saving the message, so a
 * slow coordinator must not hold every turn up.
 */
export const SNAPSHOT_TIMEOUT_MS = 1_000;
/** How long a reservation or a report may take, so a stuck one can't keep a turn's object up. */
export const WRITE_TIMEOUT_MS = 5_000;

export function toSnapshot(snapshot: CoordinatorSnapshot): HealthSnapshot {
  const health = new Map<string, ModelHealth>();
  const quota = new Map<string, ModelQuota>();
  for (const reading of snapshot.models) {
    health.set(reading.id, reading.health);
    if (reading.quota) quota.set(reading.id, reading.quota);
  }
  return { health, quota, capacityLeft: snapshot.capacityLeft };
}

/** `promise`, or a rejection once `ms` have passed. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`No answer within ${String(ms)} ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * Where the models' state is kept: the ModelCoordinator, except with the offline test models,
 * whose outages tests stage and which must not open breakers.
 */
export function modelHealth(env: Cloudflare.Env): ModelHealthStore {
  return env.CHAT_MODEL === 'scripted' ? UNTRACKED_HEALTH : coordinatorHealth(env);
}

/** Health and quota kept by the ModelCoordinator Durable Object, shared by every turn. */
export function coordinatorHealth(env: Cloudflare.Env): ModelHealthStore {
  const coordinator = () =>
    countedStub(env.MODEL_COORDINATOR.get(env.MODEL_COORDINATOR.idFromName(COORDINATOR_NAME)));
  return {
    async snapshot(traceId, available, options) {
      try {
        return toSnapshot(
          await within(
            coordinator().snapshot([...available], options?.probe ?? true),
            SNAPSHOT_TIMEOUT_MS,
          ),
        );
      } catch (error) {
        log('warn', 'model_health_unread', { traceId, error: serializeError(error) });
        return NO_HEALTH;
      }
    },
    async reserve(reservation, traceId) {
      try {
        await within(coordinator().reserve(reservation), WRITE_TIMEOUT_MS);
        return true;
      } catch (error) {
        log('warn', 'model_quota_unreserved', { traceId, error: serializeError(error) });
        return false;
      }
    },
    async report(report, traceId) {
      if (report.calls.length === 0 && report.settlements.length === 0) return;
      try {
        await within(coordinator().report(report), WRITE_TIMEOUT_MS);
      } catch (error) {
        log('warn', 'model_health_unreported', { traceId, error: serializeError(error) });
      }
    },
    async release(probes, traceId) {
      if (probes.length === 0) return;
      try {
        await within(coordinator().release([...probes]), WRITE_TIMEOUT_MS);
      } catch (error) {
        log('warn', 'model_probe_unreleased', { traceId, error: serializeError(error) });
      }
    },
  };
}
