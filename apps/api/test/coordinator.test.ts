import {
  BREAKER,
  chatNeuronsPerDay,
  MODELS,
  neuronsFor,
  QUOTA,
  type CallResult,
  type ModelInfo,
  type ProviderId,
  type Reservation,
} from '@nexus/core';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  coordinatorHealth,
  heldProbes,
  NO_HEALTH,
  SNAPSHOT_TIMEOUT_MS,
} from '../src/routing/health';
import { coordinator, resetModelHealth } from './helpers/health';

const GROQ = 'groq:openai/gpt-oss-120b';
const WAI = 'workers-ai:@cf/openai/gpt-oss-120b';
const WAI_MODELS = [
  'workers-ai:@cf/google/gemma-4-26b-a4b-it',
  WAI,
  'workers-ai:@cf/openai/gpt-oss-20b',
];
const BOTH = ['groq', 'workers-ai'];

const failed = (at: number, model = GROQ): CallResult => ({ model, outcome: 'failed', at });
const report = (calls: unknown[] = [], settlements: unknown[] = []) =>
  coordinator().report({ calls, settlements });
const reservation = (
  id: string,
  inputTokens: number,
  outputTokens: number,
  model = GROQ,
  at = Date.now(),
): Reservation => ({ id, model, at, inputTokens, outputTokens });

function model(id: string): ModelInfo {
  const found = MODELS.find((entry) => entry.id === id);
  if (!found) throw new Error(`No model ${id}`);
  return found;
}

beforeEach(async () => {
  await resetModelHealth();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ModelCoordinator: health', () => {
  it('knows nothing of models it has not heard of', async () => {
    expect(await coordinator().snapshot(BOTH)).toEqual({ models: [], capacityLeft: 1 });
  });

  it('opens a breaker after three failures in a row, for every turn to see', async () => {
    const now = Date.now();
    await report([failed(now), failed(now), failed(now)]);
    expect((await coordinator().snapshot()).models).toEqual([
      { id: GROQ, health: { breaker: 'open', successRate: 0 } },
    ]);
  });

  it('hands out one probe once the cooldown has passed', async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    const [first] = (await coordinator().snapshot()).models;
    const [second] = (await coordinator().snapshot()).models;
    expect(first?.health.breaker).toBe('half_open');
    expect(second?.health.breaker).toBe('open');

    await report([{ model: GROQ, outcome: 'ok', at: Date.now(), firstTokenMs: 400 }]);
    const [after] = (await coordinator().snapshot()).models;
    expect(after?.health).toMatchObject({ breaker: 'closed', latencyMs: 400 });
  });

  it('leaves the probe for a turn when a reading calls no model (Phase 10)', async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    // The picker and the usage meter: the model is ready for its probe, and stays so.
    for (let reading = 0; reading < 3; reading += 1) {
      const [peek] = (await coordinator().snapshot(BOTH, false)).models;
      expect(peek?.health.breaker).toBe('half_open');
    }
    // The next turn takes it, and only that one.
    const [turn] = (await coordinator().snapshot(BOTH)).models;
    const [other] = (await coordinator().snapshot(BOTH)).models;
    expect(turn?.health.breaker).toBe('half_open');
    expect(other?.health.breaker).toBe('open');
    // A peek while the probe is out sees it out.
    const [peek] = (await coordinator().snapshot(BOTH, false)).models;
    expect(peek?.health.breaker).toBe('open');
  });

  it('names the probe to the turn that took it, and to no peek (Phase 12)', async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    const [peek] = (await coordinator().snapshot(BOTH, false)).models;
    expect(peek?.health).toEqual({ breaker: 'half_open', successRate: 0 });
    const [turn] = (await coordinator().snapshot(BOTH)).models;
    expect(turn?.health.probe).toBeGreaterThan(Date.now());
    const [other] = (await coordinator().snapshot(BOTH)).models;
    expect(other?.health).toEqual({ breaker: 'open', successRate: 0 });
  });

  it('gives an unused probe back, so the next turn takes it at once (known issue 16)', async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    const [turn] = (await coordinator().snapshot(BOTH)).models;
    const until = turn?.health.probe ?? 0;
    expect((await coordinator().snapshot(BOTH)).models[0]?.health.breaker).toBe('open');

    await coordinator().release([{ model: GROQ, until }]);
    const [next] = (await coordinator().snapshot(BOTH)).models;
    expect(next?.health.breaker).toBe('half_open');
    // Only once: the next turn holds it now.
    expect((await coordinator().snapshot(BOTH)).models[0]?.health.breaker).toBe('open');
  });

  it("keeps another turn's probe when a turn gives back one that has run out", async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    await coordinator().snapshot(BOTH);
    const stale = Date.now() - 1;
    await coordinator().release([{ model: GROQ, until: stale }]);
    expect((await coordinator().snapshot(BOTH)).models[0]?.health.breaker).toBe('open');
  });

  it('changes nothing when the probe reported first, or the release is unreadable', async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    const [turn] = (await coordinator().snapshot(BOTH)).models;
    const until = turn?.health.probe ?? 0;
    // The probe failed: the breaker waits twice as long, and giving it back changes nothing.
    await report([failed(Date.now())]);
    await coordinator().release([{ model: GROQ, until }]);
    expect((await coordinator().snapshot(BOTH)).models[0]?.health.breaker).toBe('open');
    await coordinator().release('nonsense');
    await coordinator().release([
      { model: '', until: -1 },
      { model: 'unknown:model', until },
    ]);
    expect((await coordinator().snapshot(BOTH)).models.map((entry) => entry.id)).toEqual([GROQ]);
  });

  it('holds a rate-limited model back until the provider’s reset', async () => {
    const now = Date.now();
    await report([{ model: GROQ, outcome: 'rate_limited', at: now, retryAfterMs: 60_000 }]);
    const [reading] = (await coordinator().snapshot()).models;
    expect(reading).toEqual({
      id: GROQ,
      health: { breaker: 'closed' },
      quota: { headroom: 1, exhaustedUntil: now + 60_000, tokensLeftThisMinute: 8_000 },
    });
  });

  it('holds back all of Workers AI when its shared daily neurons run out', async () => {
    await report([
      { model: WAI, outcome: 'rate_limited', at: Date.now(), retryAfterMs: 3_600_000 },
    ]);
    const ids = (await coordinator().snapshot()).models.map((reading) => reading.id).sort();
    expect(ids).toEqual(WAI_MODELS);
  });

  it('drops reported calls it cannot read, and reads at most sixteen', async () => {
    const now = Date.now();
    await report([
      { model: GROQ, outcome: 'exploded', at: now },
      { model: '', outcome: 'failed', at: now },
      { outcome: 'failed', at: now },
      'nonsense',
      null,
    ]);
    await coordinator().report('nonsense');
    await coordinator().report({ calls: 'nonsense' });
    expect((await coordinator().snapshot()).models).toEqual([]);

    const many = Array.from({ length: 40 }, (_, i) => failed(now, `scripted:model-${String(i)}`));
    await report(many);
    expect((await coordinator().snapshot()).models).toHaveLength(16);
  });
});

describe('ModelCoordinator: quota', () => {
  it('counts a call from when it starts, so other routes see it', async () => {
    await coordinator().reserve(reservation('t:0', 3_000, 2_048));
    expect((await coordinator().snapshot(BOTH)).models).toEqual([
      {
        id: GROQ,
        health: { breaker: 'closed' },
        quota: { headroom: 1 - 5_048 / 200_000, tokensLeftThisMinute: 8_000 - 5_048 },
      },
    ]);
  });

  it('replaces a reservation with what the call used', async () => {
    const reserved = reservation('t:0', 3_000, 2_048);
    await coordinator().reserve(reserved);
    await report(
      [],
      [
        {
          ...reserved,
          inputTokens: 3_100,
          outputTokens: 400,
          reserved: { inputTokens: 3_000, outputTokens: 2_048 },
        },
      ],
    );
    const [reading] = (await coordinator().snapshot(BOTH)).models;
    expect(reading?.quota?.tokensLeftThisMinute).toBe(8_000 - 3_500);
  });

  it('shares Workers AI’s neurons between its models, and counts what is left', async () => {
    await coordinator().reserve(reservation('t:0', 200_000, 0, WAI));
    const snapshot = await coordinator().snapshot(BOTH);

    const budget = chatNeuronsPerDay('workers-ai') ?? 0;
    const used = neuronsFor(model(WAI), { inputTokens: 200_000, outputTokens: 0 });
    expect(snapshot.models.map((reading) => reading.id).sort()).toEqual(WAI_MODELS);
    for (const reading of snapshot.models) {
      expect(reading.quota?.headroom).toBeCloseTo(1 - used / budget);
    }
    // Groq's two models are untouched; Workers AI's allowance counts as the answers it holds.
    const typical = QUOTA.typicalAnswer.inputTokens + QUOTA.typicalAnswer.outputTokens;
    const groq = 2 * (200_000 / typical);
    const wai = budget / neuronsFor(model(WAI), QUOTA.typicalAnswer);
    expect(snapshot.capacityLeft).toBeCloseTo((groq + wai * (1 - used / budget)) / (groq + wai));
    // Only the providers set up count.
    expect((await coordinator().snapshot(['groq'])).capacityLeft).toBe(1);
  });

  it('holds a model back once its daily tokens are used up, and says until when', async () => {
    const earlier = Date.now() - 2 * QUOTA.hourMs;
    await coordinator().reserve(reservation('a:0', 100_000, 0, GROQ, earlier));
    await coordinator().reserve(reservation('b:0', 100_000, 0, GROQ, earlier));
    const snapshot = await coordinator().snapshot(['groq']);
    expect(snapshot.models[0]?.quota).toEqual({
      headroom: 0,
      exhaustedUntil: (Math.floor(earlier / QUOTA.hourMs) + 1) * QUOTA.hourMs + QUOTA.dayMs,
      tokensLeftThisMinute: 8_000,
    });
    // Groq's smaller model still has all of its own allowance.
    expect(snapshot.capacityLeft).toBeCloseTo(0.5);
  });

  it('drops reservations and settlements it cannot read', async () => {
    await coordinator().reserve({ ...reservation('t:0', 1, 1), id: '' });
    await coordinator().reserve({ ...reservation('t:1', 1, 1), inputTokens: -1 });
    await coordinator().reserve(reservation('t:2', 1, 1, 'groq:not-a-model'));
    await coordinator().reserve('nonsense');
    await report([], [{ id: 't:3', model: GROQ }, 'nonsense']);
    expect(await coordinator().snapshot(BOTH)).toEqual({ models: [], capacityLeft: 1 });
  });
});

describe('coordinatorHealth', () => {
  const available = new Set<ProviderId>(['groq', 'workers-ai']);

  it('turns readings into what the router reads', async () => {
    const store = coordinatorHealth(env);
    const now = Date.now();
    await store.report(
      {
        calls: [
          failed(now),
          failed(now),
          failed(now),
          {
            model: 'groq:openai/gpt-oss-20b',
            outcome: 'rate_limited',
            at: now,
            retryAfterMs: 9_000,
          },
        ],
        settlements: [],
      },
      'trace',
    );
    const snapshot = await store.snapshot('trace', available);
    expect(snapshot.health.get(GROQ)?.breaker).toBe('open');
    expect(snapshot.quota.get('groq:openai/gpt-oss-20b')?.exhaustedUntil).toBe(now + 9_000);
    expect(snapshot.quota.has(GROQ)).toBe(false);
    expect(snapshot.capacityLeft).toBe(1);
  });

  it('takes the probe for a turn, and leaves it when asked to (Phase 10)', async () => {
    const store = coordinatorHealth(env);
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await store.report({ calls: [failed(long), failed(long), failed(long)], settlements: [] }, 't');
    const peek = await store.snapshot('trace', available, { probe: false });
    expect(peek.health.get(GROQ)?.breaker).toBe('half_open');
    const turn = await store.snapshot('trace', available);
    expect(turn.health.get(GROQ)?.breaker).toBe('half_open');
    expect((await store.snapshot('trace', available)).health.get(GROQ)?.breaker).toBe('open');
  });

  it("gives back the probes a turn's snapshot took (Phase 12)", async () => {
    const store = coordinatorHealth(env);
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await store.report({ calls: [failed(long), failed(long), failed(long)], settlements: [] }, 't');
    expect(heldProbes(NO_HEALTH)).toEqual([]);
    const turn = await store.snapshot('trace', available);
    const probes = heldProbes(turn);
    expect(probes).toEqual([{ model: GROQ, until: turn.health.get(GROQ)?.probe }]);
    expect(heldProbes(await store.snapshot('trace', available))).toEqual([]);

    await store.release(probes, 'trace');
    expect((await store.snapshot('trace', available)).health.get(GROQ)?.breaker).toBe('half_open');
  });

  it('reserves a call, and says when the reservation was recorded', async () => {
    const store = coordinatorHealth(env);
    expect(await store.reserve(reservation('t:0', 1_000, 1_000), 'trace')).toBe(true);
    const snapshot = await store.snapshot('trace', available);
    expect(snapshot.quota.get(GROQ)?.tokensLeftThisMinute).toBe(6_000);
  });

  it('counts every model as healthy, and says so in the log, when the coordinator fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = {
      ...env,
      MODEL_COORDINATOR: {
        idFromName: () => {
          throw new Error('no such namespace');
        },
      },
    } as unknown as Cloudflare.Env;
    const store = coordinatorHealth(broken);

    expect(await store.snapshot('trace', available)).toBe(NO_HEALTH);
    expect(await store.reserve(reservation('t:0', 1, 1), 'trace')).toBe(false);
    await expect(
      store.report({ calls: [failed(Date.now())], settlements: [] }, 'trace'),
    ).resolves.toBeUndefined();
    await expect(
      store.release([{ model: GROQ, until: Date.now() }], 'trace'),
    ).resolves.toBeUndefined();
    const events = warn.mock.calls.map((call) => JSON.stringify(call[0]));
    for (const event of [
      'model_health_unread',
      'model_quota_unreserved',
      'model_health_unreported',
      'model_probe_unreleased',
    ]) {
      expect(events.some((line) => line.includes(event))).toBe(true);
    }
  });

  it('starts the turn without the coordinator when it is slow to answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stuck = {
      ...env,
      MODEL_COORDINATOR: {
        idFromName: () => 'models',
        get: () => ({ snapshot: () => new Promise(() => undefined) }),
      },
    } as unknown as Cloudflare.Env;
    vi.useFakeTimers();
    const reading = coordinatorHealth(stuck).snapshot('trace', available);
    await vi.advanceTimersByTimeAsync(SNAPSHOT_TIMEOUT_MS);
    expect(await reading).toBe(NO_HEALTH);
    expect(
      warn.mock.calls.some((call) => JSON.stringify(call[0]).includes('model_health_unread')),
    ).toBe(true);
  });
});
