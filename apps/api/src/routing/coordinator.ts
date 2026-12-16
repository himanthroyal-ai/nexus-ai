import {
  applyCalls,
  applySearchAttempts,
  applyUsage,
  dailyCapacityLeft,
  EMPTY_USAGE,
  findProvider,
  MODELS,
  readHealth,
  readQuota,
  readSearchProvider,
  releaseProbe,
  SEARCH_PROVIDER_IDS,
  type CallResult,
  type ModelHealth,
  type ModelQuota,
  type ModelRecord,
  type PoolRecord,
  type ProviderId,
  type Reservation,
  type SearchProviderReading,
  type SearchUsageRecord,
  type Settlement,
  type UsageRecord,
} from '@nexus/core';
import { DurableObject } from 'cloudflare:workers';
import { z } from 'zod';

/** One model's state, as a route reads it. */
export interface ModelReading {
  readonly id: string;
  readonly health: ModelHealth;
  /** Set once the model has been used, or while the provider refuses it. */
  readonly quota?: ModelQuota | undefined;
}

/** Every model's state as a route reads it, and how much of today's free allowance is left. */
export interface CoordinatorSnapshot {
  readonly models: readonly ModelReading[];
  /** The share of today's free allowance unused, 0 to 1: fair-share caps shrink with it. */
  readonly capacityLeft: number;
}

/** A breaker's test call a turn took with its snapshot: when its hold ends names it. */
export interface HeldProbe {
  readonly model: string;
  readonly until: number;
}

/** What a turn reports once its calls have ended. */
export interface CallReport {
  /** What the calls say of each model's health. */
  readonly calls: readonly CallResult[];
  /** What the calls used, to replace what they reserved. */
  readonly settlements: readonly Settlement[];
}

/** The name of the one coordinator object. */
export const COORDINATOR_NAME = 'models';

const HEALTH_PREFIX = 'model:';
const USAGE_PREFIX = 'usage:';
const POOL_PREFIX = 'pool:';
/** Search providers' health, and their use of this month's allowance (core web/providers.ts). */
const SEARCH_HEALTH_PREFIX = 'search:';
const SEARCH_USAGE_PREFIX = 'search-usage:';

/** The most calls one report may carry: a turn makes at most four, its side tasks a few more. */
const MAX_REPORTED_CALLS = 16;

const CallResultSchema = z.object({
  model: z.string().min(1).max(128),
  outcome: z.enum(['ok', 'failed', 'rate_limited']),
  at: z.number().int().nonnegative(),
  firstTokenMs: z.number().nonnegative().optional(),
  retryAfterMs: z.number().nonnegative().optional(),
});

const Tokens = z.number().int().nonnegative().max(10_000_000);
const ReservationSchema = z.object({
  id: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  at: z.number().int().nonnegative(),
  inputTokens: Tokens,
  outputTokens: Tokens,
});
const SettlementSchema = ReservationSchema.extend({
  reserved: z.object({ inputTokens: Tokens, outputTokens: Tokens }).optional(),
});
const HeldProbeSchema = z.object({
  model: z.string().min(1).max(128),
  until: z.number().int().nonnegative(),
});

const ReportSchema = z.object({
  calls: z.array(z.unknown()).optional(),
  settlements: z.array(z.unknown()).optional(),
});

/** A longer wait is garbage: the search adapters take a Retry-After as a day at most. */
const MONTH_MS = 31 * 86_400_000;

/** One search's tries: one per provider, at most. */
const SearchAttemptSchema = z.object({
  provider: z.enum(SEARCH_PROVIDER_IDS),
  outcome: z.enum(['ok', 'failed', 'rate_limited', 'exhausted', 'refused']),
  at: z.number().int().nonnegative(),
  // No search costs anywhere near a month's allowance: a larger figure is garbage.
  cost: z.number().nonnegative().max(1_000).optional(),
  retryAfterMs: z.number().nonnegative().max(MONTH_MS).optional(),
});

/** The items of `items` that parse; the rest are dropped. */
function valid<T>(schema: z.ZodType<T>, items: readonly unknown[] | undefined): T[] {
  const parsed: T[] = [];
  for (const item of (items ?? []).slice(0, MAX_REPORTED_CALLS)) {
    const result = schema.safeParse(item);
    if (result.success) parsed.push(result.data);
  }
  return parsed;
}

/**
 * Keeps every model's circuit breaker, recent health and free quota (ARCHITECTURE §7), and the
 * same for the web search providers (§9). There is one object, named `models`: a route needs
 * every model's state at once, and the traffic of free tiers is far below what one object
 * serves. A turn reads it once; each model call reserves what it may use as it starts; and the
 * turn reports its calls once its answer has been sent. A search reads the providers' state as
 * it starts and reports its tries as it ends. Only the API reaches it, through its binding.
 */
export class ModelCoordinator extends DurableObject {
  /**
   * Every model with a record, as one route sees it now, and the share of today's allowance
   * left across `available` providers. A breaker ready for its probe hands it to this reading,
   * unless `probe` is false: a reading that never calls a model (the picker, the usage meter)
   * sees the breaker as half open but leaves the probe for a turn (Phase 10).
   */
  snapshot(available: readonly unknown[] = [], probe: unknown = true): CoordinatorSnapshot {
    const now = Date.now();
    const kv = this.ctx.storage.kv;
    const health = this.records<ModelRecord>(HEALTH_PREFIX);
    const usage = this.records<UsageRecord>(USAGE_PREFIX);
    const pools = this.records<PoolRecord>(POOL_PREFIX);
    const ids = new Set([
      ...health.keys(),
      ...usage.keys(),
      ...MODELS.filter((model) => pools.has(model.provider)).map((model) => model.id),
    ]);

    const models: ModelReading[] = [];
    for (const id of ids) {
      const record = health.get(id);
      let reading: ModelHealth = { breaker: 'closed' };
      if (record) {
        const read = readHealth(record, now);
        if (read.record !== record && probe !== false) {
          kv.put(`${HEALTH_PREFIX}${id}`, read.record);
        }
        // A reading that leaves the probe holds none, and has none to give back.
        const { probe: held, ...peek } = read.health;
        reading = probe === false || held === undefined ? peek : read.health;
      }
      const quota = this.quota(id, record, usage, pools, now);
      models.push({ id, health: reading, ...(quota && { quota }) });
    }
    return {
      models,
      capacityLeft: dailyCapacityLeft({ usage, pools }, providers(available), now),
    };
  }

  /** Counts what a call may use as it starts. A reservation it can't read is dropped. */
  reserve(reservation: unknown): void {
    const [parsed] = valid(ReservationSchema, [reservation]);
    if (parsed) this.applyUsage([parsed], []);
  }

  /** Records what a turn's calls did and used. Calls it can't read are dropped. */
  report(report: unknown): void {
    const parsed = ReportSchema.safeParse(report);
    if (!parsed.success) return;
    const calls = valid(CallResultSchema, parsed.data.calls);
    if (calls.length > 0) {
      const kv = this.ctx.storage.kv;
      const records = this.records<ModelRecord>(HEALTH_PREFIX);
      for (const [id, record] of applyCalls(records, calls)) {
        kv.put(`${HEALTH_PREFIX}${id}`, record);
      }
    }
    this.applyUsage([], valid(SettlementSchema, parsed.data.settlements));
  }

  /**
   * Gives back the test calls a turn took with its snapshot, once its calls have been reported:
   * a probe the turn used has reported already, and this changes nothing for it. One the turn
   * didn't use (it answered with another model, or never started) goes to the next reading,
   * instead of holding the model back from every turn until its hold ends (known issue 16).
   */
  release(probes: unknown): void {
    if (!Array.isArray(probes)) return;
    const kv = this.ctx.storage.kv;
    for (const { model, until } of valid(HeldProbeSchema, probes)) {
      const key = `${HEALTH_PREFIX}${model}`;
      const record = kv.get<ModelRecord>(key);
      if (!record) continue;
      const released = releaseProbe(record, until);
      if (released !== record) kv.put(key, released);
    }
  }

  /**
   * Every search provider with a record, as one search sees it now: read just before the search,
   * not with the turn's snapshot, since most turns never search. A breaker ready for its probe
   * hands it to this reading.
   */
  searchSnapshot(): SearchProviderReading[] {
    const now = Date.now();
    const kv = this.ctx.storage.kv;
    const health = this.records<ModelRecord>(SEARCH_HEALTH_PREFIX);
    const usage = this.records<SearchUsageRecord>(SEARCH_USAGE_PREFIX);
    const readings: SearchProviderReading[] = [];
    for (const id of SEARCH_PROVIDER_IDS) {
      const kept = health.get(id);
      if (!kept && !usage.has(id)) continue;
      const { reading, record } = readSearchProvider(id, kept, usage.get(id), now);
      if (record && record !== kept) kv.put(`${SEARCH_HEALTH_PREFIX}${id}`, record);
      readings.push(reading);
    }
    return readings;
  }

  /** Records what one search's tries did and used. Tries it can't read are dropped. */
  reportSearch(attempts: unknown): void {
    if (!Array.isArray(attempts)) return;
    const parsed = valid(SearchAttemptSchema, attempts);
    if (parsed.length === 0) return;
    const kv = this.ctx.storage.kv;
    const changed = applySearchAttempts(
      {
        health: this.records(SEARCH_HEALTH_PREFIX),
        usage: this.records(SEARCH_USAGE_PREFIX),
      },
      parsed,
    );
    for (const [id, record] of changed.health) kv.put(`${SEARCH_HEALTH_PREFIX}${id}`, record);
    for (const [id, record] of changed.usage) kv.put(`${SEARCH_USAGE_PREFIX}${id}`, record);
  }

  private applyUsage(reservations: Reservation[], settlements: Settlement[]): void {
    if (reservations.length === 0 && settlements.length === 0) return;
    const kv = this.ctx.storage.kv;
    const changed = applyUsage(
      { usage: this.records(USAGE_PREFIX), pools: this.records(POOL_PREFIX) },
      { reservations, settlements },
      Date.now(),
    );
    for (const [id, record] of changed.usage) kv.put(`${USAGE_PREFIX}${id}`, record);
    for (const [id, pool] of changed.pools) kv.put(`${POOL_PREFIX}${id}`, pool);
  }

  /** The records stored under `prefix`, by id. */
  private records<T>(prefix: string): Map<string, T> {
    const records = new Map<string, T>();
    for (const [key, record] of this.ctx.storage.kv.list<T>({ prefix })) {
      records.set(key.slice(prefix.length), record);
    }
    return records;
  }

  /** A model's quota, once it has been used, or while the provider refuses it. */
  private quota(
    id: string,
    record: ModelRecord | undefined,
    usage: ReadonlyMap<string, UsageRecord>,
    pools: ReadonlyMap<string, PoolRecord>,
    now: number,
  ): ModelQuota | undefined {
    const held =
      record?.limitedUntil !== undefined && record.limitedUntil > now
        ? record.limitedUntil
        : undefined;
    const model = MODELS.find((entry) => entry.id === id);
    if (!model) return held === undefined ? undefined : { headroom: 1, exhaustedUntil: held };
    const pool = pools.get(model.provider);
    if (!usage.has(id) && !pool && held === undefined) return undefined;
    return readQuota(model, usage.get(id) ?? EMPTY_USAGE, pool, now, held);
  }
}

/** The providers named in `available` that exist. */
function providers(available: readonly unknown[]): Set<ProviderId> {
  const known = new Set<ProviderId>();
  for (const id of available.slice(0, 16)) {
    if (typeof id !== 'string') continue;
    const provider = findProvider(id);
    if (provider) known.add(provider.id);
  }
  return known;
}
