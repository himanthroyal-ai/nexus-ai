/**
 * Free quota, per model (ARCHITECTURE §7.5), as pure state changes: the ModelCoordinator keeps
 * the records, and tests drive the clock.
 *
 * A call reserves what it may use as it starts, so routes taken meanwhile count it, and settles
 * with what it used once it ends. A model's published limits then give the share of its daily
 * allowance left, the tokens it has left this minute and, for a limit that is used up, when it
 * frees. Workers AI's models share one daily allowance of neurons: one pool for the provider.
 */
import { MODELS, PROVIDERS, type ModelInfo, type ProviderId } from './registry';
import type { ModelQuota } from './router';

export const QUOTA = {
  /** Per-minute limits count the last minute... */
  minuteMs: 60_000,
  /** ...and daily ones the last day, an hour at a time: Groq refills them continuously. */
  hourMs: 3_600_000,
  dayMs: 86_400_000,
  /** Workers AI neurons kept back each day for embeddings, reranking and speech. */
  neuronsKeptBack: 1_500,
  /** A typical answer, for weighing daily allowances against each other. */
  typicalAnswer: { inputTokens: 2_000, outputTokens: 500 },
  /** The most calls a minute keeps: far above any free limit, to bound a record's size. */
  maxMinuteCalls: 1_000,
} as const;

/** Tokens, as a call estimates or reports them. */
export interface TokenCount {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** One call in a model's last minute. */
export interface MinuteCall {
  /** The call's id, to settle it by. */
  readonly id: string;
  /** When it started, epoch milliseconds. */
  readonly at: number;
  readonly tokens: number;
}

/** One hour of a model's usage. */
export interface HourUsage {
  /** Hours since the epoch. */
  readonly hour: number;
  readonly requests: number;
  readonly tokens: number;
}

/** A model's recent usage: plain data, so a Durable Object can store it. */
export interface UsageRecord {
  /** The calls of the last minute, in the order they started. */
  readonly minute: readonly MinuteCall[];
  /** The last day, an hour at a time, oldest first. */
  readonly hours: readonly HourUsage[];
}

export const EMPTY_USAGE: UsageRecord = { minute: [], hours: [] };

/** A provider's shared daily allowance (Workers AI's neurons): what one UTC day used. */
export interface PoolRecord {
  /** Days since the epoch, in UTC. */
  readonly day: number;
  readonly neurons: number;
}

/** What a call may use, sent as it starts: its prompt, and the answer's whole reserve. */
export interface Reservation extends TokenCount {
  /** Unique to the call: its turn's trace id and its number in the turn. */
  readonly id: string;
  /** The registry id. */
  readonly model: string;
  /** When the call started, epoch milliseconds. */
  readonly at: number;
}

/** What a call used, sent once it ended. It replaces what the call reserved. */
export interface Settlement extends Reservation {
  /** What the call reserved, when its reservation was recorded. */
  readonly reserved?: TokenCount | undefined;
}

function total(count: TokenCount): number {
  return count.inputTokens + count.outputTokens;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

const dayOf = (at: number): number => Math.floor(at / QUOTA.dayMs);
const hourOf = (at: number): number => Math.floor(at / QUOTA.hourMs);

/** The neurons a call uses on a provider that counts them (Workers AI); 0 elsewhere. */
export function neuronsFor(model: ModelInfo, count: TokenCount): number {
  if (!model.neurons) return 0;
  return (
    (count.inputTokens * model.neurons.input + count.outputTokens * model.neurons.output) /
    1_000_000
  );
}

/** The neurons answers may use each day on a provider that counts them; the rest is kept back. */
export function chatNeuronsPerDay(provider: ProviderId): number | undefined {
  const perDay = PROVIDERS[provider].neuronsPerDay;
  return perDay === undefined ? undefined : perDay - QUOTA.neuronsKeptBack;
}

// ── Recording calls ─────────────────────────────────────────────────────────────────────────
/** Forgets what no window counts any more at `now`. */
function prune(record: UsageRecord, now: number): UsageRecord {
  const minute = record.minute.filter((call) => call.at > now - QUOTA.minuteMs);
  const hours = record.hours.filter((entry) => (entry.hour + 1) * QUOTA.hourMs > now - QUOTA.dayMs);
  return minute.length === record.minute.length && hours.length === record.hours.length
    ? record
    : { minute, hours };
}

/** The hours after adding a call's change to the hour it started in. */
function addToHour(
  hours: readonly HourUsage[],
  at: number,
  requests: number,
  tokens: number,
): readonly HourUsage[] {
  const hour = hourOf(at);
  const index = hours.findIndex((entry) => entry.hour === hour);
  if (index === -1) {
    if (requests <= 0 && tokens <= 0) return hours;
    return [...hours, { hour, requests: Math.max(0, requests), tokens: Math.max(0, tokens) }].sort(
      (a, b) => a.hour - b.hour,
    );
  }
  return hours.map((entry, i) =>
    i === index
      ? {
          hour,
          requests: Math.max(0, entry.requests + requests),
          tokens: Math.max(0, entry.tokens + tokens),
        }
      : entry,
  );
}

/** The pool after a change of `neurons` by a call that started at `at`; only today counts. */
function addToPool(
  pool: PoolRecord | undefined,
  at: number,
  neurons: number,
  now: number,
): PoolRecord | undefined {
  const today = dayOf(now);
  if (dayOf(at) !== today || neurons === 0) return pool;
  const used = pool?.day === today ? pool.neurons : 0;
  return { day: today, neurons: Math.max(0, used + neurons) };
}

/** The record after a call reserved what it may use. A reservation recorded before is ignored. */
function reserve(
  record: UsageRecord,
  reservation: Reservation,
  now: number,
): { readonly record: UsageRecord; readonly added: boolean } {
  const current = prune(record, now);
  if (current.minute.some((call) => call.id === reservation.id)) {
    return { record: current, added: false };
  }
  const tokens = total(reservation);
  return {
    record: {
      minute:
        reservation.at > now - QUOTA.minuteMs
          ? [...current.minute, { id: reservation.id, at: reservation.at, tokens }].slice(
              -QUOTA.maxMinuteCalls,
            )
          : current.minute,
      hours: addToHour(current.hours, reservation.at, 1, tokens),
    },
    added: true,
  };
}

/**
 * The record after a call settled. What it used replaces what it reserved; a call whose
 * reservation was lost counts now. When the turn couldn't tell whether its reservation arrived
 * but it did, the reserved estimate stays in the hours: too much rather than too little.
 */
function settle(
  record: UsageRecord,
  settlement: Settlement,
  now: number,
): { readonly record: UsageRecord; readonly counted: 'change' | 'whole' | 'none' } {
  const current = prune(record, now);
  const used = total(settlement);
  const index = current.minute.findIndex((call) => call.id === settlement.id);
  const minute =
    index === -1
      ? current.minute
      : current.minute.map((call, i) => (i === index ? { ...call, tokens: used } : call));

  if (settlement.reserved) {
    return {
      record: {
        minute,
        hours: addToHour(current.hours, settlement.at, 0, used - total(settlement.reserved)),
      },
      counted: 'change',
    };
  }
  if (index !== -1) return { record: { minute, hours: current.hours }, counted: 'none' };
  return {
    record: {
      minute:
        settlement.at > now - QUOTA.minuteMs
          ? [...minute, { id: settlement.id, at: settlement.at, tokens: used }].slice(
              -QUOTA.maxMinuteCalls,
            )
          : minute,
      hours: addToHour(current.hours, settlement.at, 1, used),
    },
    counted: 'whole',
  };
}

/** What the ModelCoordinator keeps of usage: per model, and per shared pool. */
export interface UsageState {
  readonly usage: ReadonlyMap<string, UsageRecord>;
  /** By provider id. */
  readonly pools: ReadonlyMap<string, PoolRecord>;
}

/**
 * Applies reservations and settlements, and returns the records that changed. Calls to a model
 * the registry doesn't know are ignored.
 */
export function applyUsage(
  state: UsageState,
  changes: {
    readonly reservations?: readonly Reservation[];
    readonly settlements?: readonly Settlement[];
  },
  now: number,
  models: readonly ModelInfo[] = MODELS,
): { usage: Map<string, UsageRecord>; pools: Map<string, PoolRecord> } {
  const usage = new Map<string, UsageRecord>();
  const pools = new Map<string, PoolRecord>();
  const record = (id: string): UsageRecord => usage.get(id) ?? state.usage.get(id) ?? EMPTY_USAGE;
  const addNeurons = (model: ModelInfo, at: number, neurons: number): void => {
    if (chatNeuronsPerDay(model.provider) === undefined) return;
    const current = pools.get(model.provider) ?? state.pools.get(model.provider);
    const next = addToPool(current, at, neurons, now);
    if (next && next !== current) pools.set(model.provider, next);
  };

  for (const reservation of changes.reservations ?? []) {
    const model = models.find((entry) => entry.id === reservation.model);
    if (!model) continue;
    const { record: next, added } = reserve(record(model.id), reservation, now);
    usage.set(model.id, next);
    if (added) addNeurons(model, reservation.at, neuronsFor(model, reservation));
  }
  for (const settlement of changes.settlements ?? []) {
    const model = models.find((entry) => entry.id === settlement.model);
    if (!model) continue;
    const { record: next, counted } = settle(record(model.id), settlement, now);
    usage.set(model.id, next);
    if (counted === 'whole') addNeurons(model, settlement.at, neuronsFor(model, settlement));
    if (counted === 'change' && settlement.reserved) {
      addNeurons(
        model,
        settlement.at,
        neuronsFor(model, settlement) - neuronsFor(model, settlement.reserved),
      );
    }
  }
  return { usage, pools };
}

// ── Reading the quota ───────────────────────────────────────────────────────────────────────
/** Requests and tokens over the last day. */
function dayUsage(record: UsageRecord, now: number) {
  const hours = prune(record, now).hours;
  return {
    hours,
    requests: hours.reduce((sum, entry) => sum + entry.requests, 0),
    tokens: hours.reduce((sum, entry) => sum + entry.tokens, 0),
  };
}

/**
 * The model's quota at `now`, as the router reads it; undefined when nothing limits it.
 * `heldUntil` is a rate limit's hold, from the model's health record.
 *
 * Headroom is the share of the daily allowance left: per-minute limits change too fast to rank
 * by, so they only hold a model back once they are used up.
 */
export function readQuota(
  model: ModelInfo,
  record: UsageRecord,
  pool: PoolRecord | undefined,
  now: number,
  heldUntil?: number,
): ModelQuota | undefined {
  const limits = model.limits.kind === 'published' ? model.limits : undefined;
  const neuronBudget = model.neurons ? chatNeuronsPerDay(model.provider) : undefined;
  const held = heldUntil !== undefined && heldUntil > now ? heldUntil : undefined;
  if (!limits && neuronBudget === undefined) {
    return held === undefined ? undefined : { headroom: 1, exhaustedUntil: held };
  }

  const minute = prune(record, now).minute;
  const minuteTokens = minute.reduce((sum, call) => sum + call.tokens, 0);
  const minuteFrees = Math.min(...minute.map((call) => call.at)) + QUOTA.minuteMs;
  const day = dayUsage(record, now);
  const dayFrees =
    Math.min(...day.hours.map((entry) => entry.hour + 1)) * QUOTA.hourMs + QUOTA.dayMs;
  const today = dayOf(now);
  const neurons = pool?.day === today ? pool.neurons : 0;

  const dailyShares: number[] = [];
  const freesAt: number[] = held === undefined ? [] : [held];
  const count = (used: number, limit: number | undefined, frees: number, daily: boolean) => {
    if (limit === undefined) return;
    if (daily) dailyShares.push(used / limit);
    if (used >= limit) freesAt.push(frees);
  };
  count(minute.length, limits?.requestsPerMinute, minuteFrees, false);
  count(minuteTokens, limits?.tokensPerMinute, minuteFrees, false);
  count(day.requests, limits?.requestsPerDay, dayFrees, true);
  count(day.tokens, limits?.tokensPerDay, dayFrees, true);
  count(neurons, neuronBudget, (today + 1) * QUOTA.dayMs, true);

  return {
    headroom: clamp01(1 - Math.max(0, ...dailyShares)),
    ...(freesAt.length > 0 && { exhaustedUntil: Math.max(...freesAt) }),
    ...(limits?.tokensPerMinute !== undefined && {
      tokensLeftThisMinute: Math.max(0, limits.tokensPerMinute - minuteTokens),
    }),
  };
}

/**
 * About how many typical answers (QUOTA.typicalAnswer) a model's free allowance holds in a day:
 * its own daily limits, or on Workers AI, the neurons its provider leaves for answers (shared
 * with its other models). Undefined when the limits are unknown (Gemini's are unpublished) or
 * there are none (local and offline models).
 */
export function answersPerDay(model: ModelInfo): number | undefined {
  const typical = QUOTA.typicalAnswer;
  const neuronBudget = model.neurons ? chatNeuronsPerDay(model.provider) : undefined;
  if (neuronBudget !== undefined) {
    const perAnswer = neuronsFor(model, typical);
    return perAnswer > 0 ? neuronBudget / perAnswer : undefined;
  }
  if (model.limits.kind !== 'published') return undefined;
  const { requestsPerDay, tokensPerDay } = model.limits;
  if (requestsPerDay === undefined && tokensPerDay === undefined) return undefined;
  return Math.min(
    requestsPerDay ?? Number.POSITIVE_INFINITY,
    (tokensPerDay ?? Number.POSITIVE_INFINITY) / total(typical),
  );
}

/**
 * The share of today's free allowance still unused across the providers set up, 0 to 1: what
 * fair-share caps shrink with. Each allowance counts as the typical answers it holds, so a small
 * one weighs less. With no daily limits to count (Gemini's are unpublished; Ollama and the
 * offline models have none), the share is 1.
 */
export function dailyCapacityLeft(
  state: UsageState,
  available: ReadonlySet<ProviderId>,
  now: number,
  models: readonly ModelInfo[] = MODELS,
): number {
  let capacity = 0;
  let left = 0;
  const typical = QUOTA.typicalAnswer;
  for (const model of models) {
    if (!available.has(model.provider) || model.limits.kind !== 'published') continue;
    const { requestsPerDay, tokensPerDay } = model.limits;
    if (requestsPerDay === undefined && tokensPerDay === undefined) continue;
    const answers = Math.min(
      requestsPerDay ?? Number.POSITIVE_INFINITY,
      (tokensPerDay ?? Number.POSITIVE_INFINITY) / total(typical),
    );
    const day = dayUsage(state.usage.get(model.id) ?? EMPTY_USAGE, now);
    const used = Math.max(
      requestsPerDay === undefined ? 0 : day.requests / requestsPerDay,
      tokensPerDay === undefined ? 0 : day.tokens / tokensPerDay,
    );
    capacity += answers;
    left += answers * clamp01(1 - used);
  }
  for (const provider of available) {
    const budget = chatNeuronsPerDay(provider);
    if (budget === undefined) continue;
    // The costliest model's answers: the allowance holds at least that many.
    const perAnswer = Math.max(
      0,
      ...models.filter((model) => model.provider === provider).map((m) => neuronsFor(m, typical)),
    );
    if (perAnswer === 0) continue;
    const pool = state.pools.get(provider);
    const used = pool?.day === dayOf(now) ? pool.neurons / budget : 0;
    capacity += budget / perAnswer;
    left += (budget / perAnswer) * clamp01(1 - used);
  }
  return capacity === 0 ? 1 : left / capacity;
}
