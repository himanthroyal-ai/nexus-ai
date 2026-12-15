import {
  AdminOverviewSchema,
  ModelSwitchSchema,
  type AdminModel,
  type AdminModelStat,
} from '@nexus/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allowanceState,
  allowanceText,
  databaseState,
  durationText,
  errorRateText,
  fetchAdminOverview,
  megabytesText,
  modelState,
  modelStateText,
  percentText,
  statName,
  switchModel,
} from '@/lib/admin';
import type * as ApiModule from '@/lib/api';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));

afterEach(() => {
  vi.clearAllMocks();
});

const model = (changes: Partial<AdminModel> = {}): AdminModel => ({
  id: 'groq:openai/gpt-oss-120b',
  name: 'GPT-OSS 120B',
  provider: 'groq',
  providerName: 'Groq',
  configured: true,
  enabled: true,
  switchedAt: null,
  breaker: 'closed',
  successRate: 1,
  latencyMs: 420,
  headroom: 0.5,
  exhaustedUntil: null,
  ...changes,
});

const stat = (changes: Partial<AdminModelStat> = {}): AdminModelStat => ({
  provider: 'groq',
  model: 'groq:openai/gpt-oss-120b',
  requests: 20,
  errors: 3,
  p50LatencyMs: 400,
  p95LatencyMs: 1_800,
  ...changes,
});

describe('the admin API', () => {
  it('asks for the overview over the span given, and checks what comes back', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    const signal = new AbortController().signal;
    await fetchAdminOverview(30, { signal });
    expect(api.apiRequest).toHaveBeenCalledWith('/api/v1/admin?days=30', AdminOverviewSchema, {
      signal,
    });
  });

  it('switches a model by posting the change', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    await switchModel({ modelId: 'groq:x', enabled: false });
    expect(api.apiRequest).toHaveBeenCalledWith('/api/v1/admin/model-switches', ModelSwitchSchema, {
      method: 'POST',
      body: { modelId: 'groq:x', enabled: false },
    });
  });
});

describe('the numbers in words', () => {
  it('rounds shares to whole percentages, with a sliver still showing', () => {
    expect(percentText(0)).toBe('0%');
    expect(percentText(0.004)).toBe('under 1%');
    expect(percentText(0.01)).toBe('1%');
    expect(percentText(0.426)).toBe('43%');
    expect(percentText(1)).toBe('100%');
  });

  it('gives times in ms below a second, then in seconds', () => {
    expect(durationText(null)).toBe('–');
    expect(durationText(0)).toBe('0 ms');
    expect(durationText(419.6)).toBe('420 ms');
    expect(durationText(999)).toBe('999 ms');
    expect(durationText(1_000)).toBe('1.0 s');
    expect(durationText(1_850)).toBe('1.9 s');
  });

  it('gives sizes in MB as the free plan counts them', () => {
    expect(megabytesText(0)).toBe('0.0 MB');
    expect(megabytesText(50_541_363)).toBe('48.2 MB');
    expect(megabytesText(500 * 1024 * 1024)).toBe('500.0 MB');
  });

  it("gives a model's error rate, or a dash with no calls", () => {
    expect(errorRateText(stat())).toBe('15%');
    expect(errorRateText(stat({ errors: 0 }))).toBe('0%');
    expect(errorRateText(stat({ requests: 0, errors: 0 }))).toBe('–');
  });

  it("says today's allowance is running low from 20% down, and used up at none", () => {
    expect(allowanceState(1)).toBe('ok');
    expect(allowanceState(0.21)).toBe('ok');
    expect(allowanceState(0.2)).toBe('low');
    expect(allowanceState(0.004)).toBe('low');
    expect(allowanceState(0)).toBe('used_up');
    expect(allowanceText(0.5)).toBe('50%');
    expect(allowanceText(0.2)).toBe('20%, running low');
    expect(allowanceText(0.004)).toBe('under 1%, running low');
    expect(allowanceText(0)).toBe('0%, used up');
  });

  it('says a database is nearly full from 80%, and full at its limit', () => {
    expect(databaseState(0, 100)).toBe('ok');
    expect(databaseState(79, 100)).toBe('ok');
    expect(databaseState(80, 100)).toBe('near');
    expect(databaseState(99, 100)).toBe('near');
    expect(databaseState(100, 100)).toBe('full');
    expect(databaseState(130, 100)).toBe('full');
  });

  it('names a statistic by its model, or by its id when the registry has none', () => {
    const models = [model(), model({ id: 'groq:other', name: 'Other' })];
    expect(statName(stat(), models)).toBe('GPT-OSS 120B');
    expect(statName(stat({ model: 'groq:other' }), models)).toBe('Other');
    expect(statName(stat({ model: 'embeddinggemma-2@512' }), models)).toBe('embeddinggemma-2@512');
  });
});

describe("a model's state", () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const time = { locale: 'en-GB', timeZone: 'UTC' };

  it('puts switched off first, then a missing key, then its health', () => {
    const broken = { configured: false, breaker: 'open', exhaustedUntil: now.toISOString() };
    expect(modelState(model({ enabled: false, ...broken } as Partial<AdminModel>))).toBe('off');
    expect(modelState(model(broken as Partial<AdminModel>))).toBe('not_configured');
    expect(modelState(model({ breaker: 'open', exhaustedUntil: now.toISOString() }))).toBe(
      'failing',
    );
    expect(modelState(model({ breaker: 'half_open', exhaustedUntil: now.toISOString() }))).toBe(
      'testing',
    );
    expect(modelState(model({ exhaustedUntil: now.toISOString() }))).toBe('used_up');
    expect(modelState(model())).toBe('ok');
  });

  it('puts each state in words, with when a used-up limit is back', () => {
    const text = (changes: Partial<AdminModel>) => modelStateText(model(changes), now, time);
    expect(text({ enabled: false })).toBe('Switched off');
    expect(text({ configured: false })).toBe('No key set up');
    expect(text({ breaker: 'open' })).toBe('Failing: tried again soon');
    expect(text({ breaker: 'half_open' })).toBe('Being tested after failures');
    expect(text({ exhaustedUntil: '2026-12-15T12:30:00Z' })).toBe('Limit reached, back at 12:30');
    expect(text({ exhaustedUntil: '2026-12-16T00:00:00Z' })).toBe(
      'Limit reached, back tomorrow at 0:00',
    );
    expect(text({})).toBe('Answering');
  });
});
