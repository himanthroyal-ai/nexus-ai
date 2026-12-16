import {
  BREAKER,
  MODELS,
  QUOTA,
  type ModelHealth,
  type ModelQuota,
  type ProviderId,
} from '@nexus/core';
import {
  DailyUsageSchema,
  ErrorEnvelopeSchema,
  ModelListSchema,
  UsageHistorySchema,
} from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { coordinatorHealth } from '../src/routing/health';
import { modelOptions } from '../src/routing/picker';
import { UNKNOWN_MODEL } from '../src/routes/responses';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  USER_ID,
  type TestKeys,
} from './helpers/auth';
import { coordinator, resetModelHealth } from './helpers/health';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

// Every test starts with no usage recorded: one test's reservations must not shape the next.
beforeEach(async () => {
  await resetModelHealth();
});

const GROQ = 'groq:openai/gpt-oss-120b';
const GROQ_SMALL = 'groq:openai/gpt-oss-20b';
const TRACE_ID = '0123456789abcdef0123456789abcdef';
const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);

function call(path: string, init: { method?: string; body?: unknown } = {}) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `https://nexus.example/api/v1${path}`,
    {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    },
    env,
  );
}

/** Opens a model's breaker with failures long enough ago that it is ready for its probe. */
function failedLongAgo(model: string) {
  const at = Date.now() - BREAKER.cooldownMs - 1_000;
  const failed = { model, outcome: 'failed' as const, at };
  return coordinatorHealth(env).report(
    { calls: [failed, failed, failed], settlements: [] },
    TRACE_ID,
  );
}

/** The breaker as the next turn would see it: a turn's reading takes the probe. */
async function nextTurnSees(model: string) {
  const { models } = await coordinator().snapshot(['groq']);
  return models.find((reading) => reading.id === model)?.health.breaker;
}

/** Uses up a model's free tokens for the day, as calls an hour ago would have. */
function useUpDay(model: string) {
  const at = Date.now() - QUOTA.hourMs;
  return coordinatorHealth(env).reserve(
    { id: `${model}:${String(at)}`, model, at, inputTokens: 200_000, outputTokens: 0 },
    TRACE_ID,
  );
}

describe('modelOptions', () => {
  const groqOnly = { models: MODELS, available: new Set<ProviderId>(['groq']) };
  const none = { health: new Map<string, ModelHealth>(), quota: new Map<string, ModelQuota>() };
  const context = { trainingConsent: false, country: 'IN', now: NOW };

  it('lists the models set up here, in the registry’s order, with what the picker shows', () => {
    const options = modelOptions(groqOnly, none, context);
    expect(options.map((option) => option.id)).toEqual([GROQ, GROQ_SMALL]);
    expect(options[0]).toEqual({
      id: GROQ,
      name: 'gpt-oss-120b',
      provider: 'groq',
      providerName: 'Groq',
      contextWindow: 131_072,
      vision: false,
      mayTrain: false,
      status: 'ready',
      availableAt: null,
      // Groq's 200K tokens a day hold 80 typical answers.
      answersLeft: 80,
      blocked: null,
    });
  });

  it('shows an open breaker, a used-up limit, and the share of the day left', () => {
    const options = modelOptions(
      groqOnly,
      {
        health: new Map<string, ModelHealth>([[GROQ, { breaker: 'open' }]]),
        quota: new Map<string, ModelQuota>([
          [GROQ_SMALL, { headroom: 0.25, exhaustedUntil: NOW + 60_000 }],
        ]),
      },
      context,
    );
    expect(options[0]).toMatchObject({ status: 'unavailable', availableAt: null });
    expect(options[1]).toMatchObject({
      status: 'limited',
      availableAt: new Date(NOW + 60_000).toISOString(),
      answersLeft: 20,
    });
  });

  it('counts a limit that has freed again as ready, and a test call as usual', () => {
    const options = modelOptions(
      groqOnly,
      {
        health: new Map<string, ModelHealth>([[GROQ, { breaker: 'half_open' }]]),
        quota: new Map<string, ModelQuota>([
          [GROQ_SMALL, { headroom: 1, exhaustedUntil: NOW - 1 }],
        ]),
      },
      context,
    );
    expect(options.map((option) => option.status)).toEqual(['ready', 'ready']);
  });

  it('blocks a provider that may train without opt-in, or where it isn’t offered', () => {
    const choices = { models: MODELS, available: new Set<ProviderId>(['gemini']) };
    const blocked = (trainingConsent: boolean, country: string | undefined) =>
      modelOptions(choices, none, { trainingConsent, country, now: NOW }).map((o) => o.blocked);

    const gemini = modelOptions(choices, none, context);
    expect(gemini.length).toBeGreaterThan(0);
    for (const option of gemini) {
      expect(option).toMatchObject({ mayTrain: true, vision: true, answersLeft: null });
    }
    expect(blocked(false, 'IN')).toEqual(gemini.map(() => 'no_consent'));
    expect(blocked(true, 'DE')).toEqual(gemini.map(() => 'region'));
    // An unknown country counts as one where it isn't offered.
    expect(blocked(true, undefined)).toEqual(gemini.map(() => 'region'));
    expect(blocked(true, 'IN')).toEqual(gemini.map(() => null));
  });

  it('blocks a model an administrator switched off, before anything else', () => {
    const choices = { models: MODELS, available: new Set<ProviderId>(['groq', 'gemini']) };
    const gemini = MODELS.find((model) => model.provider === 'gemini')?.id ?? '';
    const options = modelOptions(choices, none, {
      ...context,
      trainingConsent: false,
      switchedOff: new Set([GROQ, gemini]),
    });
    const blockOf = (id: string) => options.find((option) => option.id === id)?.blocked;
    expect(blockOf(GROQ)).toBe('switched_off');
    expect(blockOf(gemini)).toBe('switched_off');
    expect(blockOf(GROQ_SMALL)).toBeNull();
  });
});

describe('GET /api/v1/models', () => {
  it('lists each model with its health and quota, and the caller’s opt-in', async () => {
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/user_preferences'
        ? json({ allow_training_providers: false })
        : request.url.pathname === '/rest/v1/model_switches'
          ? json([])
          : unexpected(request),
    );
    await useUpDay(GROQ);

    const response = await call('/models');

    expect(response.status).toBe(200);
    const { models } = ModelListSchema.parse(await response.json());
    // Tests set up Groq only.
    expect(models.map((model) => model.id)).toEqual([GROQ, GROQ_SMALL]);
    expect(models[0]).toMatchObject({ status: 'limited', answersLeft: 0 });
    expect(Date.parse(models[0]?.availableAt ?? '')).toBeGreaterThan(Date.now());
    expect(models[1]).toMatchObject({ status: 'ready', answersLeft: 80, blocked: null });

    expect(requests).toHaveLength(2);
    const preferences = requests.find((r) => r.url.pathname === '/rest/v1/user_preferences');
    expect(preferences?.url.origin).toBe(PROJECT_URL);
    expect(preferences?.url.searchParams.get('select')).toBe('allow_training_providers');
    expect(preferences?.url.searchParams.get('user_id')).toBe(`eq.${USER_ID}`);
    expect(preferences?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('shows a model ready for its test call, and leaves the call to a turn (Phase 10)', async () => {
    interceptFetch((request) =>
      request.url.pathname === '/rest/v1/user_preferences'
        ? json({ allow_training_providers: false })
        : request.url.pathname === '/rest/v1/model_switches'
          ? json([])
          : unexpected(request),
    );
    await failedLongAgo(GROQ);

    // Opened twice, the picker shows it ready both times: it never took the probe.
    for (let opened = 0; opened < 2; opened += 1) {
      const { models } = ModelListSchema.parse(await (await call('/models')).json());
      expect(models.find((model) => model.id === GROQ)?.status).toBe('ready');
    }
    expect(await nextTurnSees(GROQ)).toBe('half_open');
  });

  it('reads the switches as the user, and blocks a model switched off', async () => {
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/user_preferences'
        ? json({ allow_training_providers: false })
        : request.url.pathname === '/rest/v1/model_switches'
          ? json([{ model_id: GROQ_SMALL }])
          : unexpected(request),
    );

    const response = await call('/models');

    const { models } = ModelListSchema.parse(await response.json());
    expect(models.map((model) => [model.id, model.blocked])).toEqual([
      [GROQ, null],
      [GROQ_SMALL, 'switched_off'],
    ]);
    const switches = requests.find((r) => r.url.pathname === '/rest/v1/model_switches');
    expect(switches?.url.searchParams.get('select')).toBe('model_id');
    expect(switches?.url.searchParams.get('enabled')).toBe('eq.false');
    expect(switches?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('counts every model as on when the switches can’t be read', async () => {
    interceptFetch((request) =>
      request.url.pathname === '/rest/v1/user_preferences'
        ? json({ allow_training_providers: false })
        : json({ message: 'down' }, { status: 503 }),
    );

    const response = await call('/models');

    expect(response.status).toBe(200);
    const { models } = ModelListSchema.parse(await response.json());
    expect(models.map((model) => model.blocked)).toEqual([null, null]);
  });
});

describe('GET /api/v1/me/usage', () => {
  function fakeCount(count: { messages: number; cap: number; full_cap: number }) {
    return interceptFetch((request) =>
      request.url.pathname === '/rest/v1/rpc/daily_usage' ? json(count) : unexpected(request),
    );
  }

  it('returns today’s messages against the cap, and when the count starts again', async () => {
    const requests = fakeCount({ messages: 12, cap: 40, full_cap: 40 });
    const before = Date.now();

    const response = await call('/me/usage');

    expect(response.status).toBe(200);
    const usage = DailyUsageSchema.parse(await response.json());
    expect(usage).toMatchObject({ messages: 12, cap: 40, fullCap: 40 });
    // The next midnight UTC.
    const resets = Date.parse(usage.resetsAt);
    expect(resets % QUOTA.dayMs).toBe(0);
    expect(resets).toBeGreaterThan(before);
    expect(resets).toBeLessThanOrEqual(Date.now() + QUOTA.dayMs);
    // Counted as the user, under Row Level Security, with the whole allowance left.
    expect(JSON.parse(requests[0]?.body ?? 'null')).toEqual({ p_capacity_left: 1 });
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('leaves a breaker’s test call to a turn (Phase 10)', async () => {
    fakeCount({ messages: 12, cap: 40, full_cap: 40 });
    await failedLongAgo(GROQ);
    expect((await call('/me/usage')).status).toBe(200);
    expect(await nextTurnSees(GROQ)).toBe('half_open');
  });

  it('asks for the cap with the share of today’s free capacity left', async () => {
    const requests = fakeCount({ messages: 12, cap: 10, full_cap: 40 });
    await useUpDay(GROQ);
    await useUpDay(GROQ_SMALL);

    const usage = DailyUsageSchema.parse(await (await call('/me/usage')).json());

    expect(usage).toMatchObject({ messages: 12, cap: 10, fullCap: 40 });
    expect(JSON.parse(requests[0]?.body ?? 'null')).toEqual({ p_capacity_left: 0 });
  });
});

describe('GET /api/v1/me/usage/history', () => {
  const day = (date: string, messages = 0) => ({
    day: date,
    messages,
    tokens: messages * 1000,
    web_searches: 1,
    speech_seconds: 95,
    pictures: 2,
  });
  const ROW = {
    today: '2026-12-15',
    days: [day('2026-12-14'), day('2026-12-15', 7)],
    limits: {
      messages: 40,
      messages_full: 40,
      web_searches: 15,
      speech_seconds: 900,
      pictures: 40,
    },
  };

  it('leaves a breaker’s test call to a turn (Phase 10)', async () => {
    interceptFetch((request) =>
      request.url.pathname === '/rest/v1/rpc/my_usage' ? json(ROW) : unexpected(request),
    );
    await failedLongAgo(GROQ);
    expect((await call('/me/usage/history')).status).toBe(200);
    expect(await nextTurnSees(GROQ)).toBe('half_open');
  });

  it('returns the days and the limits, read as the user, for 30 days', async () => {
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/rpc/my_usage' ? json(ROW) : unexpected(request),
    );
    const before = Date.now();

    const response = await call('/me/usage/history');

    expect(response.status).toBe(200);
    const history = UsageHistorySchema.parse(await response.json());
    expect(history.today).toBe('2026-12-15');
    expect(history.days).toEqual([
      { day: '2026-12-14', messages: 0, tokens: 0, webSearches: 1, speechSeconds: 95, pictures: 2 },
      {
        day: '2026-12-15',
        messages: 7,
        tokens: 7000,
        webSearches: 1,
        speechSeconds: 95,
        pictures: 2,
      },
    ]);
    expect(history.limits).toEqual({
      messages: 40,
      messagesFull: 40,
      webSearches: 15,
      speechSeconds: 900,
      pictures: 40,
    });
    const resets = Date.parse(history.resetsAt);
    expect(resets % QUOTA.dayMs).toBe(0);
    expect(resets).toBeGreaterThan(before);
    expect(JSON.parse(requests[0]?.body ?? 'null')).toEqual({ p_days: 30, p_capacity_left: 1 });
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('asks for today’s cap with the share of free capacity left', async () => {
    const requests = interceptFetch(() =>
      json({ ...ROW, limits: { ...ROW.limits, messages: 10 } }),
    );
    await useUpDay(GROQ);
    await useUpDay(GROQ_SMALL);

    const history = UsageHistorySchema.parse(await (await call('/me/usage/history')).json());

    expect(history.limits).toMatchObject({ messages: 10, messagesFull: 40 });
    expect(JSON.parse(requests[0]?.body ?? 'null')).toEqual({ p_days: 30, p_capacity_left: 0 });
  });

  it('says to sign in again when the database refuses the token', async () => {
    interceptFetch(() => json({ code: 'PGRST303', message: 'JWT expired' }, { status: 401 }));
    expect((await call('/me/usage/history')).status).toBe(401);
  });
});

describe('choosing a model', () => {
  const CONVERSATION = '00000000-0000-4000-8000-000000000001';
  const conversationRow = (modelPreference: string | null) => ({
    id: CONVERSATION,
    title: 'Chat',
    pinned: false,
    archived_at: null,
    project_id: null,
    model_preference: modelPreference,
    created_at: '2026-12-01T00:00:00+00:00',
    updated_at: '2026-12-11T10:00:00+00:00',
  });

  it('refuses a model the server doesn’t know, before reaching the database', async () => {
    const requests = interceptFetch(unexpected);
    const refused = [
      await call(`/conversations/${CONVERSATION}`, {
        method: 'PATCH',
        body: { modelPreference: 'openai:gpt-5' },
      }),
      await call('/conversations', { method: 'POST', body: { modelPreference: 'gpt-oss-120b' } }),
      await call('/me/preferences', { method: 'PATCH', body: { defaultModel: 'nope' } }),
    ];
    for (const response of refused) {
      expect(response.status).toBe(400);
      expect(ErrorEnvelopeSchema.parse(await response.json()).error).toMatchObject({
        code: 'bad_request',
        message: UNKNOWN_MODEL,
      });
    }
    expect(requests).toHaveLength(0);
  });

  it('saves Auto, a known model, or no choice (the user’s default)', async () => {
    const requests = interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/conversations') {
        const body = JSON.parse(request.body) as { model_preference?: string | null };
        return json(conversationRow(body.model_preference ?? null));
      }
      return unexpected(request);
    });
    for (const choice of ['auto', GROQ_SMALL, null]) {
      const response = await call(`/conversations/${CONVERSATION}`, {
        method: 'PATCH',
        body: { modelPreference: choice },
      });
      expect(response.status).toBe(200);
    }
    expect(requests.map((request) => JSON.parse(request.body) as unknown)).toEqual([
      { model_preference: 'auto' },
      { model_preference: GROQ_SMALL },
      { model_preference: null },
    ]);
  });
});
