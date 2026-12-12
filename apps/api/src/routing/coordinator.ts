import {
  applyCalls,
  applyUsage,
  dailyCapacityLeft,
  EMPTY_USAGE,
  findProvider,
  MODELS,
  readHealth,
  readQuota,
  type CallResult,
  type ModelHealth,
  type ModelQuota,
  type ModelRecord,
  type PoolRecord,
  type ProviderId,
  type Reservation,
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
const ReportSchema = z.object({
  calls: z.array(z.unknown()).optional(),
  settlements: z.array(z.unknown()).optional(),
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
 * Keeps every model's circuit breaker, recent health and free quota (ARCHITECTURE §7). There
 * is one object, named `models`: a route needs every model's state at once, and the traffic of
 * free tiers is far below what one object serves. A turn reads it once; each model call reserves
 * what it may use as it starts; and the turn reports its calls once its answer has been sent.
 * Only the API reaches it, through its binding.
 */
export class ModelCoordinator extends DurableObject {
  /**
   * Every model with a record, as one route sees it now, and the share of today's allowance
   * left across `available` providers. A breaker ready for its probe hands it to this reading.
   */
  snapshot(available: readonly unknown[] = []): CoordinatorSnapshot {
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
        if (read.record !== record) kv.put(`${HEALTH_PREFIX}${id}`, read.record);
        reading = read.health;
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
