import { BREAKER, SEARCH_QUOTA, type SearchAttempt, type SearchProviderId } from '@nexus/core';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SNAPSHOT_TIMEOUT_MS } from '../src/routing/health';
import { coordinatorSearchState } from '../src/web';
import { coordinator, resetModelHealth } from './helpers/health';

const failed = (at: number, provider: SearchProviderId = 'tavily'): SearchAttempt => ({
  provider,
  outcome: 'failed',
  at,
});
const report = (attempts: unknown) => coordinator().reportSearch(attempts);
const snapshot = () => coordinator().searchSnapshot();

/** Settings whose coordinator can't be reached. */
const broken = {
  ...env,
  MODEL_COORDINATOR: {
    idFromName: () => {
      throw new Error('no such namespace');
    },
  },
} as unknown as Cloudflare.Env;

beforeEach(async () => {
  await resetModelHealth();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ModelCoordinator: search providers', () => {
  it('knows nothing of providers it has not heard of', async () => {
    expect(await snapshot()).toEqual([]);
  });

  it('counts what each search used of the month’s allowance', async () => {
    const now = Date.now();
    await report([{ provider: 'exa', outcome: 'ok', at: now, cost: 0.005 }]);
    await report([{ provider: 'exa', outcome: 'ok', at: now, cost: 0.006 }]);
    // Without a cost from the provider, a search counts as its usual price.
    await report([{ provider: 'tavily', outcome: 'ok', at: now }]);

    const readings = await snapshot();
    expect(readings.map((reading) => reading.id)).toEqual(['tavily', 'exa']);
    expect(readings[0]).toEqual({
      id: 'tavily',
      health: { breaker: 'closed', successRate: 1 },
      used: 1,
    });
    expect(readings[1]?.used).toBeCloseTo(0.011);
  });

  it('starts each month’s count afresh', async () => {
    const lastMonth = Date.now() - 40 * 86_400_000;
    await report([{ provider: 'tavily', outcome: 'ok', at: lastMonth, cost: 900 }]);
    expect(await snapshot()).toEqual([{ id: 'tavily', health: { breaker: 'closed' }, used: 0 }]);

    await report([{ provider: 'tavily', outcome: 'ok', at: Date.now(), cost: 1 }]);
    expect((await snapshot())[0]?.used).toBe(1);
  });

  it('opens a provider’s breaker after three failures in a row', async () => {
    const now = Date.now();
    await report([failed(now), failed(now), failed(now)]);
    expect(await snapshot()).toEqual([
      { id: 'tavily', health: { breaker: 'open', successRate: 0 }, used: 0 },
    ]);
  });

  it('hands out one probe once the cooldown has passed', async () => {
    const long = Date.now() - BREAKER.cooldownMs - 1_000;
    await report([failed(long), failed(long), failed(long)]);
    const [first] = await snapshot();
    const [second] = await snapshot();
    expect(first?.health.breaker).toBe('half_open');
    expect(second?.health.breaker).toBe('open');

    await report([{ provider: 'tavily', outcome: 'ok', at: Date.now() }]);
    const [after] = await snapshot();
    expect(after?.health.breaker).toBe('closed');
  });

  it('holds back a provider that refused us: until it said, or half a day once used up', async () => {
    const now = Date.now();
    await report([
      { provider: 'tavily', outcome: 'exhausted', at: now },
      { provider: 'exa', outcome: 'rate_limited', at: now, retryAfterMs: 30_000 },
    ]);
    expect(await snapshot()).toEqual([
      {
        id: 'tavily',
        health: { breaker: 'closed' },
        used: 0,
        heldUntil: now + SEARCH_QUOTA.exhaustedHoldMs,
      },
      { id: 'exa', health: { breaker: 'closed' }, used: 0, heldUntil: now + 30_000 },
    ]);
  });

  it('records nothing for a request a provider refused as invalid', async () => {
    await report([{ provider: 'exa', outcome: 'refused', at: Date.now() }]);
    expect(await snapshot()).toEqual([]);
  });

  it('drops tries it cannot read, and reads at most sixteen', async () => {
    const now = Date.now();
    await report([
      { provider: 'google', outcome: 'ok', at: now },
      { provider: 'tavily', outcome: 'exploded', at: now },
      { provider: 'tavily', outcome: 'ok', at: -1 },
      { provider: 'tavily', outcome: 'ok', at: now, cost: 5_000 },
      { provider: 'tavily', outcome: 'ok', at: now, cost: -1 },
      { provider: 'exa', outcome: 'rate_limited', at: now, retryAfterMs: 365 * 86_400_000 },
      'nonsense',
      null,
    ]);
    await report('nonsense');
    await report({ attempts: [] });
    expect(await snapshot()).toEqual([]);

    const many = Array.from({ length: 40 }, () => ({
      provider: 'tavily',
      outcome: 'ok',
      at: now,
      cost: 1,
    }));
    await report(many);
    expect((await snapshot())[0]?.used).toBe(16);
  });

  it('keeps search providers and models apart', async () => {
    const now = Date.now();
    await report([failed(now), failed(now), failed(now)]);
    expect(await coordinator().snapshot(['groq'])).toEqual({ models: [], capacityLeft: 1 });

    await resetModelHealth();
    const call = { model: 'groq:openai/gpt-oss-120b', outcome: 'failed', at: now };
    await coordinator().report({ calls: [call, call, call], settlements: [] });
    expect(await snapshot()).toEqual([]);
  });
});

describe('coordinatorSearchState', () => {
  it('reads every provider’s state by its id, and reports a search’s tries', async () => {
    const store = coordinatorSearchState(env);
    const now = Date.now();
    await store.report(
      [
        { provider: 'exa', outcome: 'ok', at: now, cost: 0.005 },
        { provider: 'firecrawl', outcome: 'exhausted', at: now },
      ],
      'trace',
    );
    const readings = await store.read('trace');
    expect([...readings.keys()]).toEqual(['exa', 'firecrawl']);
    expect(readings.get('exa')?.used).toBe(0.005);
    expect(readings.get('firecrawl')?.heldUntil).toBe(now + SEARCH_QUOTA.exhaustedHoldMs);
  });

  it('counts every provider as healthy, and says so in the log, when the coordinator fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = coordinatorSearchState(broken);

    expect((await store.read('trace')).size).toBe(0);
    await expect(store.report([failed(Date.now())], 'trace')).resolves.toBeUndefined();
    const events = warn.mock.calls.map((call) => JSON.stringify(call[0]));
    for (const event of ['search_health_unread', 'search_health_unreported']) {
      expect(events.some((line) => line.includes(event))).toBe(true);
    }
  });

  it('does not reach the coordinator for a search that tried nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await coordinatorSearchState(broken).report([], 'trace');
    expect(warn).not.toHaveBeenCalled();
  });

  it('searches without the coordinator when it is slow to answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stuck = {
      ...env,
      MODEL_COORDINATOR: {
        idFromName: () => 'models',
        get: () => ({ searchSnapshot: () => new Promise(() => undefined) }),
      },
    } as unknown as Cloudflare.Env;
    vi.useFakeTimers();
    const reading = coordinatorSearchState(stuck).read('trace');
    await vi.advanceTimersByTimeAsync(SNAPSHOT_TIMEOUT_MS);
    expect((await reading).size).toBe(0);
    expect(
      warn.mock.calls.some((call) => JSON.stringify(call[0]).includes('search_health_unread')),
    ).toBe(true);
  });
});
