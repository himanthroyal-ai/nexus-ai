import { describe, expect, it } from 'vitest';
import {
  answersPerDay,
  applyUsage,
  chatNeuronsPerDay,
  dailyCapacityLeft,
  EMPTY_USAGE,
  MODELS,
  neuronsFor,
  QUOTA,
  readQuota,
  type ModelInfo,
  type PoolRecord,
  type ProviderId,
  type Reservation,
  type Settlement,
  type UsageRecord,
} from '../src';

const GROQ = 'groq:openai/gpt-oss-120b';
const GROQ_SMALL = 'groq:openai/gpt-oss-20b';
const WAI = 'workers-ai:@cf/openai/gpt-oss-120b';
const WAI_SMALL = 'workers-ai:@cf/openai/gpt-oss-20b';
/** 10:00 UTC. */
const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);

function model(id: string): ModelInfo {
  const found = MODELS.find((entry) => entry.id === id);
  if (!found) throw new Error(`No model ${id}`);
  return found;
}

const reservation = (
  id: string,
  at: number,
  inputTokens: number,
  outputTokens: number,
  modelId = GROQ,
): Reservation => ({ id, model: modelId, at, inputTokens, outputTokens });

/** The coordinator's records, kept as it keeps them. */
class Usage {
  readonly usage = new Map<string, UsageRecord>();
  readonly pools = new Map<string, PoolRecord>();

  apply(
    changes: { reservations?: Reservation[]; settlements?: Settlement[] },
    now = NOW,
  ): ReturnType<typeof applyUsage> {
    const changed = applyUsage(this, changes, now);
    for (const [id, record] of changed.usage) this.usage.set(id, record);
    for (const [id, pool] of changed.pools) this.pools.set(id, pool);
    return changed;
  }

  read(id: string, now = NOW, heldUntil?: number) {
    const entry = model(id);
    return readQuota(
      entry,
      this.usage.get(id) ?? EMPTY_USAGE,
      this.pools.get(entry.provider),
      now,
      heldUntil,
    );
  }
}

describe('reserving and settling', () => {
  it('counts a call as it starts, so routes taken meanwhile see it', () => {
    const usage = new Usage();
    expect(usage.read(GROQ)).toEqual({ headroom: 1, tokensLeftThisMinute: 8_000 });
    usage.apply({ reservations: [reservation('t:0', NOW, 3_000, 2_048)] });
    expect(usage.read(GROQ, NOW + 1)).toEqual({
      headroom: 1 - 5_048 / 200_000,
      tokensLeftThisMinute: 8_000 - 5_048,
    });
  });

  it('replaces the reserve with what the call used', () => {
    const usage = new Usage();
    usage.apply({ reservations: [reservation('t:0', NOW, 3_000, 2_048)] });
    usage.apply(
      {
        settlements: [
          {
            ...reservation('t:0', NOW, 3_100, 400),
            reserved: { inputTokens: 3_000, outputTokens: 2_048 },
          },
        ],
      },
      NOW + 5_000,
    );
    expect(usage.read(GROQ, NOW + 5_000)).toEqual({
      headroom: 1 - 3_500 / 200_000,
      tokensLeftThisMinute: 8_000 - 3_500,
    });
  });

  it('counts a call whose reservation was lost when it settles', () => {
    const usage = new Usage();
    usage.apply({ settlements: [reservation('t:0', NOW, 1_000, 200)] }, NOW + 2_000);
    const record = usage.usage.get(GROQ);
    expect(record?.minute).toEqual([{ id: 't:0', at: NOW, tokens: 1_200 }]);
    expect(record?.hours).toEqual([{ hour: NOW / QUOTA.hourMs, requests: 1, tokens: 1_200 }]);
  });

  it('keeps the estimate when a reservation arrived though the turn could not tell', () => {
    const usage = new Usage();
    usage.apply({ reservations: [reservation('t:0', NOW, 3_000, 2_000)] });
    usage.apply({ settlements: [reservation('t:0', NOW, 3_000, 100)] }, NOW + 1_000);
    const record = usage.usage.get(GROQ);
    // The minute knows what was used; the day keeps the larger estimate, never too little.
    expect(record?.minute).toEqual([{ id: 't:0', at: NOW, tokens: 3_100 }]);
    expect(record?.hours[0]).toMatchObject({ requests: 1, tokens: 5_000 });
  });

  it('records a reservation once, however often it arrives', () => {
    const usage = new Usage();
    const once = reservation('t:0', NOW, 1_000, 1_000);
    usage.apply({ reservations: [once, once] });
    usage.apply({ reservations: [once] }, NOW + 10);
    expect(usage.usage.get(GROQ)?.hours).toEqual([
      { hour: NOW / QUOTA.hourMs, requests: 1, tokens: 2_000 },
    ]);
  });

  it('ignores models it does not know, and returns only what changed', () => {
    const usage = new Usage();
    const changed = usage.apply({
      reservations: [reservation('t:0', NOW, 10, 10, 'groq:not-a-model')],
    });
    expect(changed.usage.size).toBe(0);
    expect(changed.pools.size).toBe(0);
  });
});

describe('per-minute limits', () => {
  it('holds a model back when its requests this minute are used up, until the oldest leaves', () => {
    const usage = new Usage();
    const calls = Array.from({ length: 30 }, (_, i) =>
      reservation(`t:${String(i)}`, NOW + i, 10, 10),
    );
    usage.apply({ reservations: calls }, NOW + 29);
    expect(usage.read(GROQ, NOW + 30)?.exhaustedUntil).toBe(NOW + QUOTA.minuteMs);
    // The first call leaves the minute: one request is free again.
    expect(usage.read(GROQ, NOW + QUOTA.minuteMs)?.exhaustedUntil).toBeUndefined();
  });

  it('holds a model back when its tokens this minute are used up', () => {
    const usage = new Usage();
    usage.apply({
      reservations: [
        reservation('a:0', NOW, 3_000, 2_048),
        reservation('b:0', NOW + 1_000, 1_000, 2_048),
      ],
    });
    expect(usage.read(GROQ, NOW + 2_000)).toEqual({
      headroom: 1 - 8_096 / 200_000,
      exhaustedUntil: NOW + QUOTA.minuteMs,
      tokensLeftThisMinute: 0,
    });
  });

  it('forgets the minute after a minute, and the day after a day', () => {
    const usage = new Usage();
    usage.apply({ reservations: [reservation('t:0', NOW, 5_000, 2_000)] });
    expect(usage.read(GROQ, NOW + QUOTA.minuteMs)?.tokensLeftThisMinute).toBe(8_000);
    expect(usage.read(GROQ, NOW + QUOTA.minuteMs)?.headroom).toBeLessThan(1);
    // The hour the call started in leaves the window a day after that hour ended.
    expect(usage.read(GROQ, NOW + QUOTA.hourMs + QUOTA.dayMs)?.headroom).toBe(1);
  });
});

describe('daily limits', () => {
  it('ranks by the share of the daily allowance left, not by this minute', () => {
    const usage = new Usage();
    usage.apply({ reservations: [reservation('t:0', NOW - 2 * QUOTA.hourMs, 40_000, 10_000)] });
    expect(usage.read(GROQ)).toEqual({ headroom: 0.75, tokensLeftThisMinute: 8_000 });
  });

  it('holds a model back when its tokens for the day are used up, until they refill', () => {
    const usage = new Usage();
    const start = NOW - 5 * QUOTA.hourMs;
    usage.apply({
      reservations: Array.from({ length: 40 }, (_, i) =>
        reservation(`t:${String(i)}`, start + i * 60_000, 4_000, 1_000),
      ),
    });
    const quota = usage.read(GROQ);
    expect(quota?.headroom).toBe(0);
    // Groq refills continuously: the oldest hour leaves the day first.
    expect(quota?.exhaustedUntil).toBe(start + QUOTA.hourMs + QUOTA.dayMs);
    expect(usage.read(GROQ_SMALL)).toEqual({ headroom: 1, tokensLeftThisMinute: 8_000 });
  });
});

describe('Workers AI’s shared neurons', () => {
  it('fills one pool from every Workers AI model', () => {
    const usage = new Usage();
    usage.apply({
      reservations: [
        reservation('t:0', NOW, 2_000, 500, WAI),
        reservation('t:1', NOW, 2_000, 500, WAI_SMALL),
      ],
    });
    const used =
      neuronsFor(model(WAI), { inputTokens: 2_000, outputTokens: 500 }) +
      neuronsFor(model(WAI_SMALL), { inputTokens: 2_000, outputTokens: 500 });
    expect(usage.pools.get('workers-ai')?.neurons).toBeCloseTo(used);
    const budget = chatNeuronsPerDay('workers-ai') ?? 0;
    expect(budget).toBe(10_000 - QUOTA.neuronsKeptBack);
    // Both models see the shared pool, and neither has a per-minute token limit.
    for (const id of [WAI, WAI_SMALL]) {
      expect(usage.read(id)?.headroom).toBeCloseTo(1 - used / budget);
      expect(usage.read(id)?.tokensLeftThisMinute).toBeUndefined();
    }
  });

  it('settles with the neurons a call used', () => {
    const usage = new Usage();
    usage.apply({ reservations: [reservation('t:0', NOW, 2_000, 4_096, WAI)] });
    usage.apply(
      {
        settlements: [
          {
            ...reservation('t:0', NOW, 2_000, 500, WAI),
            reserved: { inputTokens: 2_000, outputTokens: 4_096 },
          },
        ],
      },
      NOW + 3_000,
    );
    expect(usage.pools.get('workers-ai')?.neurons).toBeCloseTo(
      neuronsFor(model(WAI), { inputTokens: 2_000, outputTokens: 500 }),
    );
  });

  it('holds every Workers AI model back until midnight UTC once the pool is used up', () => {
    const usage = new Usage();
    const budget = chatNeuronsPerDay('workers-ai') ?? 0;
    const perCall = neuronsFor(model(WAI), { inputTokens: 100_000, outputTokens: 0 });
    const calls = Math.ceil(budget / perCall);
    usage.apply({
      reservations: Array.from({ length: calls }, (_, i) =>
        reservation(`t:${String(i)}`, NOW - 60_000 - i, 100_000, 0, WAI),
      ),
    });
    const midnight = Date.UTC(2026, 11, 13);
    for (const id of [WAI, WAI_SMALL, 'workers-ai:@cf/google/gemma-4-26b-a4b-it']) {
      expect(usage.read(id)).toMatchObject({ headroom: 0, exhaustedUntil: midnight });
    }
    // A new UTC day starts with the whole allowance.
    expect(usage.read(WAI, midnight)).toEqual({ headroom: 1 });
  });

  it('leaves the day before out of today’s pool', () => {
    const usage = new Usage();
    usage.apply({ reservations: [reservation('t:0', NOW - QUOTA.dayMs, 2_000, 500, WAI)] });
    expect(usage.pools.size).toBe(0);
  });
});

describe('readQuota', () => {
  it('holds back a model the provider refused, for as long as it asked', () => {
    const usage = new Usage();
    expect(usage.read(GROQ, NOW, NOW + 7_000)).toEqual({
      headroom: 1,
      exhaustedUntil: NOW + 7_000,
      tokensLeftThisMinute: 8_000,
    });
    expect(usage.read(GROQ, NOW + 7_000, NOW + 7_000)?.exhaustedUntil).toBeUndefined();
  });

  it('says nothing of a model without published limits, unless the provider refused it', () => {
    const gemini = MODELS.find((entry) => entry.provider === 'gemini');
    const ollama = MODELS.find((entry) => entry.provider === 'ollama');
    for (const entry of [gemini, ollama]) {
      if (!entry) throw new Error('missing model');
      expect(readQuota(entry, EMPTY_USAGE, undefined, NOW)).toBeUndefined();
      expect(readQuota(entry, EMPTY_USAGE, undefined, NOW, NOW + 60_000)).toEqual({
        headroom: 1,
        exhaustedUntil: NOW + 60_000,
      });
    }
  });
});

describe('answersPerDay', () => {
  it('counts the typical answers in each daily allowance, or none when it is unknown', () => {
    // Groq: 200K tokens a day hold 80 answers of 2,500 tokens; its 1,000 requests hold more.
    expect(answersPerDay(model(GROQ))).toBe(80);
    // Workers AI: the neurons left for answers, at this model's cost per answer.
    const perAnswer = neuronsFor(model(WAI), QUOTA.typicalAnswer);
    expect(answersPerDay(model(WAI))).toBeCloseTo(
      (chatNeuronsPerDay('workers-ai') ?? 0) / perAnswer,
    );
    expect(answersPerDay(model(WAI_SMALL))).toBeGreaterThan(answersPerDay(model(WAI)) ?? 0);
    const unknown = MODELS.filter((entry) => ['gemini', 'ollama'].includes(entry.provider));
    expect(unknown.length).toBeGreaterThan(0);
    for (const entry of unknown) expect(answersPerDay(entry)).toBeUndefined();
  });
});

describe('dailyCapacityLeft', () => {
  const both = new Set<ProviderId>(['groq', 'workers-ai']);

  it('is 1 with nothing used, or nothing to count', () => {
    const usage = new Usage();
    expect(dailyCapacityLeft(usage, both, NOW)).toBe(1);
    usage.apply({ reservations: [reservation('t:0', NOW, 100_000, 100_000)] });
    expect(dailyCapacityLeft(usage, new Set<ProviderId>(['gemini', 'ollama']), NOW)).toBe(1);
  });

  it('weighs each allowance by the typical answers it holds', () => {
    const usage = new Usage();
    // Groq's larger model uses all of its tokens for the day.
    usage.apply({
      reservations: Array.from({ length: 40 }, (_, i) =>
        reservation(`t:${String(i)}`, NOW - i * 60_000, 4_000, 1_000),
      ),
    });
    const typical = QUOTA.typicalAnswer.inputTokens + QUOTA.typicalAnswer.outputTokens;
    const groqAnswers = 200_000 / typical;
    const waiAnswers =
      (chatNeuronsPerDay('workers-ai') ?? 0) / neuronsFor(model(WAI), QUOTA.typicalAnswer);
    expect(dailyCapacityLeft(usage, both, NOW)).toBeCloseTo(
      (groqAnswers + waiAnswers) / (2 * groqAnswers + waiAnswers),
    );
    // Only providers that are set up count.
    expect(dailyCapacityLeft(usage, new Set<ProviderId>(['groq']), NOW)).toBeCloseTo(0.5);
    expect(dailyCapacityLeft(usage, new Set<ProviderId>(['workers-ai']), NOW)).toBe(1);
  });

  it('falls to 0 when every allowance is used up', () => {
    const usage = new Usage();
    usage.apply({
      reservations: [
        ...[GROQ, GROQ_SMALL].map((id) => reservation(`${id}:0`, NOW, 150_000, 50_000, id)),
        reservation('w:0', NOW, 1_000_000, 0, WAI),
      ],
    });
    expect(dailyCapacityLeft(usage, both, NOW)).toBe(0);
  });
});
