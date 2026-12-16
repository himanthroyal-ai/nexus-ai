/**
 * Circuit breakers and recent health, per model (ARCHITECTURE §7.6), as pure state changes: the
 * ModelCoordinator Durable Object keeps the records, and tests drive the clock.
 *
 * A breaker opens after a run of failures, or when most of the recent calls failed. After a
 * cooldown it lets one request through as a probe: a success closes it, and a failure opens it
 * again for twice as long. A rate limit is not a failure: it holds the model back until the
 * provider's reset instead.
 */
import { MODELS, PROVIDERS, type ModelInfo } from './registry';
import type { ModelHealth } from './router';

export const BREAKER = {
  /** This many failures in a row open the breaker... */
  consecutiveFailures: 3,
  /** ...as does this share of failures among the recent calls... */
  failureRate: 0.5,
  /** ...once there are at least this many. */
  minimumCalls: 10,
  /** Calls older than this are forgotten. */
  windowMs: 5 * 60_000,
  /** The most calls a record keeps. */
  maxCalls: 50,
  /** The wait before the first probe. Each failed probe doubles it, up to maxCooldownMs. */
  cooldownMs: 30_000,
  maxCooldownMs: 5 * 60_000,
  /**
   * How long one route holds the probe before another may take it. A probe's result arrives
   * when its turn ends; and a route that took the probe but chose another model never sends
   * one, so the lease must not keep a recovered model out of use for long.
   */
  probeLeaseMs: 60_000,
  /** How far each new time to the first token moves the average. */
  latencyWeight: 0.3,
  /** How long a rate limit holds a model back when the provider gave no time. */
  defaultRetryAfterMs: 60_000,
} as const;

export type BreakerSettings = { readonly [K in keyof typeof BREAKER]: number };

/** One model's record: plain data, so a Durable Object can store it. */
export interface ModelRecord {
  /** Recent calls, oldest first: when each ended, and whether it worked. */
  readonly calls: readonly { readonly at: number; readonly ok: boolean }[];
  /** Failures since the last success. */
  readonly failures: number;
  /** While the breaker is open: since when, and how long until a probe may try. */
  readonly open?: { readonly since: number; readonly cooldownMs: number } | undefined;
  /** A probe was handed out; no other until then. */
  readonly probeUntil?: number | undefined;
  /** The usual time to the first token, smoothed. */
  readonly latencyMs?: number | undefined;
  /**
   * The provider refuses the model until then (a rate limit), epoch milliseconds. Its quota
   * reading holds it back meanwhile (quota.ts).
   */
  readonly limitedUntil?: number | undefined;
}

export const EMPTY_RECORD: ModelRecord = { calls: [], failures: 0 };

/** What one model call did, as a turn reports it. */
export interface CallResult {
  /** The registry id. */
  readonly model: string;
  /**
   * `failed`: an outage, a timeout, an unreadable answer or a refused key. A request the
   * provider refused as invalid, and a call the user stopped, say nothing of its health and
   * are not reported.
   */
  readonly outcome: 'ok' | 'failed' | 'rate_limited';
  /** When the call ended, epoch milliseconds. */
  readonly at: number;
  /** For `ok`: the time from sending to the first token, when there was text. */
  readonly firstTokenMs?: number | undefined;
  /** For `rate_limited`: how long the provider asked us to wait. */
  readonly retryAfterMs?: number | undefined;
}

/** The breaker as everyone sees it at `now`. Only readHealth hands out the probe. */
function breakerAt(record: ModelRecord, now: number): ModelHealth['breaker'] {
  if (!record.open) return 'closed';
  return now < record.open.since + record.open.cooldownMs ? 'open' : 'half_open';
}

export interface HealthReading {
  /** The record to keep: it changes when this reading took the probe. */
  readonly record: ModelRecord;
  readonly health: ModelHealth;
}

/**
 * The model's health for one route, at `now`. A breaker ready for a probe is half-open for this
 * reading alone, which takes the probe: other readings see it open until the probe's result is
 * reported or its lease runs out.
 */
export function readHealth(
  record: ModelRecord,
  now: number,
  settings: BreakerSettings = BREAKER,
): HealthReading {
  const recent = record.calls.filter((call) => now - call.at <= settings.windowMs);
  let breaker = breakerAt(record, now);
  let next = record;
  if (breaker === 'half_open') {
    if (record.probeUntil !== undefined && record.probeUntil > now) breaker = 'open';
    else next = { ...record, probeUntil: now + settings.probeLeaseMs };
  }
  const health: ModelHealth = {
    breaker,
    ...(recent.length > 0 && {
      successRate: recent.filter((call) => call.ok).length / recent.length,
    }),
    ...(record.latencyMs !== undefined && { latencyMs: record.latencyMs }),
    ...(next !== record && next.probeUntil !== undefined && { probe: next.probeUntil }),
  };
  return { record: next, health };
}

/**
 * The record once a turn gives back a test call it took and didn't use: the next reading may
 * take it. Only that turn's hold is given back, `until` naming it; a later one is kept.
 */
export function releaseProbe(record: ModelRecord, until: number): ModelRecord {
  return record.probeUntil === until ? { ...record, probeUntil: undefined } : record;
}

/** The record after one call. */
export function recordCall(
  record: ModelRecord,
  call: CallResult,
  settings: BreakerSettings = BREAKER,
): ModelRecord {
  if (call.outcome === 'rate_limited') {
    const until = call.at + (call.retryAfterMs ?? settings.defaultRetryAfterMs);
    return { ...record, limitedUntil: Math.max(record.limitedUntil ?? 0, until) };
  }

  const calls = [...record.calls, { at: call.at, ok: call.outcome === 'ok' }]
    .filter((entry) => call.at - entry.at <= settings.windowMs)
    .slice(-settings.maxCalls);

  if (call.outcome === 'ok') {
    const { firstTokenMs } = call;
    const latencyMs =
      firstTokenMs === undefined
        ? record.latencyMs
        : record.latencyMs === undefined
          ? firstTokenMs
          : record.latencyMs + settings.latencyWeight * (firstTokenMs - record.latencyMs);
    // A success closes the breaker, whether it was the probe or not.
    return { calls, failures: 0, latencyMs, limitedUntil: record.limitedUntil };
  }

  const failures = record.failures + 1;
  const breaker = breakerAt(record, call.at);
  if (record.open && breaker === 'half_open') {
    // The probe failed: wait twice as long before the next one.
    const cooldownMs = Math.min(record.open.cooldownMs * 2, settings.maxCooldownMs);
    return {
      ...record,
      calls,
      failures,
      open: { since: call.at, cooldownMs },
      probeUntil: undefined,
    };
  }
  if (breaker === 'open') return { ...record, calls, failures };

  const failed = calls.filter((entry) => !entry.ok).length;
  const trips =
    failures >= settings.consecutiveFailures ||
    (calls.length >= settings.minimumCalls && failed / calls.length >= settings.failureRate);
  return {
    ...record,
    calls,
    failures,
    open: trips ? { since: call.at, cooldownMs: settings.cooldownMs } : undefined,
  };
}

/**
 * Applies a turn's calls to the records, and returns the records that changed. A rate limit on
 * a provider whose models share one daily allowance (Workers AI's neurons) holds back all of
 * its models: the allowance is spent for every one of them.
 */
export function applyCalls(
  records: ReadonlyMap<string, ModelRecord>,
  calls: readonly CallResult[],
  models: readonly ModelInfo[] = MODELS,
  settings: BreakerSettings = BREAKER,
): Map<string, ModelRecord> {
  const changed = new Map<string, ModelRecord>();
  const current = (id: string): ModelRecord => changed.get(id) ?? records.get(id) ?? EMPTY_RECORD;
  for (const call of calls) {
    const model = models.find((entry) => entry.id === call.model);
    const shared =
      call.outcome === 'rate_limited' &&
      model !== undefined &&
      PROVIDERS[model.provider].neuronsPerDay !== undefined;
    const targets = shared
      ? models.filter((entry) => entry.provider === model.provider).map((entry) => entry.id)
      : [call.model];
    for (const id of targets) {
      changed.set(id, recordCall(current(id), { ...call, model: id }, settings));
    }
  }
  return changed;
}
