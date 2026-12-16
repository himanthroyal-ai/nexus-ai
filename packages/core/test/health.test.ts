import { describe, expect, it } from 'vitest';
import {
  applyCalls,
  BREAKER,
  EMPTY_RECORD,
  readHealth,
  recordCall,
  releaseProbe,
  type CallResult,
  type ModelRecord,
} from '../src/models';

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const GROQ = 'groq:openai/gpt-oss-120b';

const ok = (at: number, firstTokenMs?: number): CallResult => ({
  model: GROQ,
  outcome: 'ok',
  at,
  firstTokenMs,
});
const failed = (at: number): CallResult => ({ model: GROQ, outcome: 'failed', at });

function replay(calls: readonly CallResult[], record: ModelRecord = EMPTY_RECORD): ModelRecord {
  return calls.reduce((current, call) => recordCall(current, call), record);
}

describe('the circuit breaker', () => {
  it('stays closed while calls succeed, and reports their success rate and speed', () => {
    const record = replay([ok(NOW, 400), ok(NOW + 1_000, 600)]);
    const { health } = readHealth(record, NOW + 2_000);
    expect(health.breaker).toBe('closed');
    expect(health.successRate).toBe(1);
    // The average moves 30% of the way to each new time.
    expect(health.latencyMs).toBeCloseTo(400 + 0.3 * 200);
  });

  it('says nothing of a model it has not seen', () => {
    expect(readHealth(EMPTY_RECORD, NOW).health).toEqual({ breaker: 'closed' });
  });

  it('opens after three failures in a row, and a success in between resets the count', () => {
    const twice = replay([failed(NOW), failed(NOW + 1), ok(NOW + 2), failed(NOW + 3)]);
    expect(readHealth(twice, NOW + 4).health.breaker).toBe('closed');
    const thrice = replay([failed(NOW + 4), failed(NOW + 5)], twice);
    expect(readHealth(thrice, NOW + 6).health.breaker).toBe('open');
  });

  it('opens when half of ten or more recent calls failed, even with no run of three', () => {
    const calls = Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? failed : ok)(NOW + i));
    const record = replay(calls);
    expect(record.failures).toBe(0);
    // The tenth call (a success) can't trip it; the eleventh, a failure, does.
    expect(readHealth(record, NOW + 10).health.breaker).toBe('closed');
    const tripped = recordCall(record, failed(NOW + 11));
    expect(readHealth(tripped, NOW + 12).health.breaker).toBe('open');
  });

  it('forgets calls older than its window', () => {
    const old = replay([failed(NOW), failed(NOW + 100)]);
    const later = NOW + BREAKER.windowMs + 1_000;
    const record = recordCall(old, ok(later));
    expect(record.calls).toHaveLength(1);
    expect(readHealth(record, later).health.successRate).toBe(1);
  });

  it('keeps at most fifty calls', () => {
    const record = replay(Array.from({ length: 80 }, (_, i) => ok(NOW + i)));
    expect(record.calls).toHaveLength(BREAKER.maxCalls);
  });

  it('lets one probe through after its cooldown, and the probe’s success closes it', () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    expect(readHealth(open, NOW + BREAKER.cooldownMs - 1).health.breaker).toBe('open');

    const ready = NOW + BREAKER.cooldownMs;
    const first = readHealth(open, ready);
    expect(first.health.breaker).toBe('half_open');
    // The next reading, before the probe reports, sees it open: one probe at a time.
    const second = readHealth(first.record, ready + 1_000);
    expect(second.health.breaker).toBe('open');

    const closed = recordCall(first.record, ok(ready + 2_000, 500));
    expect(readHealth(closed, ready + 3_000).health.breaker).toBe('closed');
    expect(closed.failures).toBe(0);
    expect(closed.open).toBeUndefined();
    expect(closed.probeUntil).toBeUndefined();
  });

  it('hands the probe out again when the first one never reports', () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    const taken = readHealth(open, NOW + BREAKER.cooldownMs).record;
    const expired = NOW + BREAKER.cooldownMs + BREAKER.probeLeaseMs;
    expect(readHealth(taken, expired).health.breaker).toBe('half_open');
  });

  it('names the probe only to the reading that took it', () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    const ready = NOW + BREAKER.cooldownMs;
    const first = readHealth(open, ready);
    expect(first.health.probe).toBe(ready + BREAKER.probeLeaseMs);
    expect(readHealth(first.record, ready + 1_000).health.probe).toBeUndefined();
    expect(readHealth(open, NOW + 1).health.probe).toBeUndefined();
    expect(readHealth(replay([ok(NOW)]), NOW).health.probe).toBeUndefined();
  });

  it('gives an unused probe back, so the next reading takes it at once (Phase 12)', () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    const ready = NOW + BREAKER.cooldownMs;
    const first = readHealth(open, ready);
    const given = releaseProbe(first.record, first.health.probe ?? 0);
    expect(given.probeUntil).toBeUndefined();
    expect(given.open).toEqual(open.open);
    const next = readHealth(given, ready + 1_000);
    expect(next.health.breaker).toBe('half_open');
    expect(next.health.probe).toBe(ready + 1_000 + BREAKER.probeLeaseMs);
  });

  it("keeps a later turn's probe when an earlier one gives back its own", () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    const ready = NOW + BREAKER.cooldownMs;
    const first = readHealth(open, ready);
    // The first hold ran out, and a second turn took the probe.
    const second = readHealth(first.record, ready + BREAKER.probeLeaseMs);
    expect(second.health.breaker).toBe('half_open');
    const kept = releaseProbe(second.record, first.health.probe ?? 0);
    expect(kept).toBe(second.record);
    expect(readHealth(kept, ready + BREAKER.probeLeaseMs + 1).health.breaker).toBe('open');
  });

  it('changes nothing when the probe already reported', () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    const ready = NOW + BREAKER.cooldownMs;
    const first = readHealth(open, ready);
    const closed = recordCall(first.record, ok(ready + 500, 300));
    expect(releaseProbe(closed, first.health.probe ?? 0)).toBe(closed);
    const reopened = recordCall(first.record, failed(ready + 500));
    expect(releaseProbe(reopened, first.health.probe ?? 0)).toBe(reopened);
  });

  it('waits twice as long after each failed probe, up to five minutes', () => {
    let record = replay([failed(NOW), failed(NOW), failed(NOW)]);
    let at = NOW;
    const cooldowns: number[] = [];
    for (let probe = 0; probe < 6; probe += 1) {
      at += record.open?.cooldownMs ?? 0;
      record = readHealth(record, at).record;
      record = recordCall(record, failed(at));
      cooldowns.push(record.open?.cooldownMs ?? 0);
    }
    expect(cooldowns).toEqual([60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  });

  it('does not extend an open breaker for failures that arrive while it is open', () => {
    const open = replay([failed(NOW), failed(NOW), failed(NOW)]);
    const later = recordCall(open, failed(NOW + 10_000));
    expect(later.open).toEqual(open.open);
  });

  it('holds a rate-limited model back for as long as the provider asked, without opening', () => {
    const record = recordCall(EMPTY_RECORD, {
      model: GROQ,
      outcome: 'rate_limited',
      at: NOW,
      retryAfterMs: 7_000,
    });
    expect(record.limitedUntil).toBe(NOW + 7_000);
    expect(record.failures).toBe(0);
    expect(readHealth(record, NOW + 6_999).health.breaker).toBe('closed');
    // Without a time, a minute; and a shorter limit never shortens a longer one.
    const unspecified = recordCall(record, { model: GROQ, outcome: 'rate_limited', at: NOW });
    expect(unspecified.limitedUntil).toBe(NOW + BREAKER.defaultRetryAfterMs);
    const shorter = recordCall(unspecified, {
      model: GROQ,
      outcome: 'rate_limited',
      at: NOW + 1,
      retryAfterMs: 1_000,
    });
    expect(shorter.limitedUntil).toBe(NOW + BREAKER.defaultRetryAfterMs);
  });
});

describe('applyCalls', () => {
  it('returns only the records that changed', () => {
    const records = new Map<string, ModelRecord>([['groq:openai/gpt-oss-20b', EMPTY_RECORD]]);
    const changed = applyCalls(records, [ok(NOW, 300), failed(NOW + 1)]);
    expect([...changed.keys()]).toEqual([GROQ]);
    expect(changed.get(GROQ)?.calls).toEqual([
      { at: NOW, ok: true },
      { at: NOW + 1, ok: false },
    ]);
  });

  it('holds back every Workers AI model when one runs out of the shared daily neurons', () => {
    const changed = applyCalls(new Map(), [
      {
        model: 'workers-ai:@cf/openai/gpt-oss-120b',
        outcome: 'rate_limited',
        at: NOW,
        retryAfterMs: 3_600_000,
      },
    ]);
    expect([...changed.keys()].sort()).toEqual([
      'workers-ai:@cf/google/gemma-4-26b-a4b-it',
      'workers-ai:@cf/openai/gpt-oss-120b',
      'workers-ai:@cf/openai/gpt-oss-20b',
    ]);
    for (const record of changed.values()) expect(record.limitedUntil).toBe(NOW + 3_600_000);
  });

  it('holds back only the one Groq model, whose limits are its own', () => {
    const changed = applyCalls(new Map(), [
      { model: GROQ, outcome: 'rate_limited', at: NOW, retryAfterMs: 5_000 },
    ]);
    expect([...changed.keys()]).toEqual([GROQ]);
  });

  it('records a model it does not know by its id alone', () => {
    const changed = applyCalls(new Map(), [
      { model: 'scripted:scripted-chat', outcome: 'rate_limited', at: NOW },
    ]);
    expect([...changed.keys()]).toEqual(['scripted:scripted-chat']);
  });
});
