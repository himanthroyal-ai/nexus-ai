import { BREAKER, MODELS, QUOTA } from '@nexus/core';
import { LATEST_EVALUATIONS } from '@nexus/eval/latest';
import {
  AdminOverviewSchema,
  DATABASE_LIMIT_BYTES,
  ErrorEnvelopeSchema,
  ModelSwitchSchema,
} from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { userDb } from '../src/db/user-db';

import { ADMIN_ONLY, adminModel, KEEP_ONE_ON, UNKNOWN_SWITCH_MODEL } from '../src/routes/admin';
import { coordinatorHealth, NO_HEALTH } from '../src/routing/health';
import { switchedOffModels } from '../src/routing/switches';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  type RecordedRequest,
  type TestKeys,
} from './helpers/auth';
import { coordinator, resetModelHealth } from './helpers/health';

let keys: TestKeys;
let admin: string;
let member: string;
beforeAll(async () => {
  keys = await createTestKeys();
  admin = await signToken(keys, {
    claims: { app_metadata: { provider: 'github', providers: ['github'], role: 'admin' } },
  });
  member = await signToken(keys);
});

beforeEach(async () => {
  await resetModelHealth();
});

// Tests set up Groq only (wrangler's test bindings).
const GROQ = 'groq:openai/gpt-oss-120b';
const GROQ_SMALL = 'groq:openai/gpt-oss-20b';
const TRACE_ID = '0123456789abcdef0123456789abcdef';

function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
): Promise<Response> {
  return Promise.resolve(
    createApp({ auth: { keySet: () => keys.keySet } }).request(
      `https://nexus.example/api/v1/admin${path}`,
      {
        method: init.method,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        headers: {
          authorization: `Bearer ${init.token ?? admin}`,
          'content-type': 'application/json',
        },
      },
      env,
    ),
  );
}

async function errorOf(response: Response) {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

const STAT = {
  provider_id: 'groq',
  model_id: GROQ,
  requests: 40,
  errors: 2,
  p50_latency_ms: 420,
  p95_latency_ms: 1800,
};

/** The database's answers to the overview's three reads and one call. */
function database(
  answers: {
    switches?: unknown;
    stats?: unknown;
    size?: unknown;
    status?: number;
    /** A read the database refuses. */
    failing?: 'switches' | 'size';
  } = {},
) {
  const failure = json({ code: '42501', message: 'permission denied' }, { status: 403 });
  return interceptFetch((request) => {
    const { pathname } = request.url;
    if (pathname === '/rest/v1/model_switches') {
      return answers.failing === 'switches' ? failure : json(answers.switches ?? []);
    }
    if (pathname === '/rest/v1/rpc/admin_model_stats') {
      return json(answers.stats ?? [STAT], { status: answers.status ?? 200 });
    }
    if (pathname === '/rest/v1/rpc/admin_database_size') {
      return answers.failing === 'size' ? failure : json(answers.size ?? 52_428_800);
    }
    return unexpected(request);
  });
}

function expectAsUser(request: RecordedRequest | undefined, token: string) {
  expect(request?.url.origin).toBe(PROJECT_URL);
  expect(request?.headers.get('authorization')).toBe(`Bearer ${token}`);
}

describe('who may see the admin page', () => {
  it('refuses a member before asking the database anything', async () => {
    const requests = interceptFetch(unexpected);
    for (const [path, method, body] of [
      ['', 'GET', undefined],
      ['/model-switches', 'POST', { modelId: GROQ, enabled: false }],
    ] as const) {
      const response = await call(path, { method, body, token: member });
      expect(response.status).toBe(403);
      expect(await errorOf(response)).toMatchObject({ code: 'forbidden', message: ADMIN_ONLY });
    }
    expect(requests).toEqual([]);
  });

  it('refuses a member who says they are an admin where the user can write', async () => {
    interceptFetch(unexpected);
    const claimed = await signToken(keys, { claims: { user_metadata: { role: 'admin' } } });
    const response = await call('', { token: claimed });
    expect(response.status).toBe(403);
  });

  it('refuses a token signed with another key, even one saying admin', async () => {
    interceptFetch(unexpected);
    const other = await createTestKeys();
    const forged = await signToken(other, {
      claims: { app_metadata: { role: 'admin' } },
      key: other.privateKey,
    });
    const response = await call('', { token: forged });
    expect(response.status).toBe(401);
  });

  it('passes on the database’s refusal, should it refuse an administrator', async () => {
    database({ stats: { code: '42501', message: 'admin_only' }, status: 403 });
    const response = await call('');
    expect(response.status).toBe(403);
  });
});

describe('GET /api/v1/admin', () => {
  it('shows every model, its health and allowance, its calls, the database and evaluations', async () => {
    const requests = database({
      switches: [{ model_id: GROQ_SMALL, enabled: false, changed_at: '2026-12-15T10:00:00+00:00' }],
    });
    // A day's free tokens of the larger model used up.
    const at = Date.now() - QUOTA.hourMs;
    await coordinatorHealth(env).reserve(
      { id: `${GROQ}:${String(at)}`, model: GROQ, at, inputTokens: 200_000, outputTokens: 0 },
      TRACE_ID,
    );

    const response = await call('');

    expect(response.status).toBe(200);
    const overview = AdminOverviewSchema.parse(await response.json());
    const groq = overview.models.find((model) => model.id === GROQ);
    expect(groq).toMatchObject({
      providerName: 'Groq',
      configured: true,
      enabled: true,
      switchedAt: null,
      breaker: 'closed',
      headroom: 0,
    });
    expect(Date.parse(groq?.exhaustedUntil ?? '')).toBeGreaterThan(Date.now());
    expect(overview.models.find((model) => model.id === GROQ_SMALL)).toMatchObject({
      enabled: false,
      switchedAt: '2026-12-15T10:00:00.000Z',
      headroom: 1,
      exhaustedUntil: null,
    });
    // Models whose provider isn't set up here are listed too, as not configured.
    expect(overview.models.some((model) => !model.configured)).toBe(true);
    expect(overview.capacityLeft).toBeGreaterThanOrEqual(0);
    expect(overview.capacityLeft).toBeLessThan(1);

    expect(overview.stats).toEqual({
      days: 7,
      models: [
        {
          provider: 'groq',
          model: GROQ,
          requests: 40,
          errors: 2,
          p50LatencyMs: 420,
          p95LatencyMs: 1800,
        },
      ],
    });
    expect(overview.database).toEqual({ bytes: 52_428_800, limitBytes: DATABASE_LIMIT_BYTES });
    expect(overview.evaluations.map((evaluation) => evaluation.id)).toEqual(
      LATEST_EVALUATIONS.map((evaluation) => evaluation.id),
    );
    expect(overview.evaluations[0]?.report).toBe(
      `packages/eval/reports/${LATEST_EVALUATIONS[0]?.report ?? ''}`,
    );

    // Each read as the administrator, so the database checks them again.
    expect(requests).toHaveLength(3);
    for (const request of requests) expectAsUser(request, admin);
    const stats = requests.find((r) => r.url.pathname === '/rest/v1/rpc/admin_model_stats');
    expect(JSON.parse(stats?.body ?? '{}')).toEqual({ p_days: 7 });
  });

  it('covers 1, 7 or 30 days, and refuses another span', async () => {
    const requests = database();
    const month = await call('?days=30');
    expect(month.status).toBe(200);
    expect(AdminOverviewSchema.parse(await month.json()).stats.days).toBe(30);
    expect((await call('?days=1')).status).toBe(200);
    const bodies = requests
      .filter((r) => r.url.pathname === '/rest/v1/rpc/admin_model_stats')
      .map((r) => JSON.parse(r.body) as unknown);
    expect(bodies).toEqual([{ p_days: 30 }, { p_days: 1 }]);

    for (const days of ['2', '0', 'week', '-7']) {
      const response = await call(`?days=${days}`);
      expect(response.status).toBe(400);
    }
  });

  it('shows nothing, rather than a part, when the switches or the size are refused', async () => {
    for (const failing of ['switches', 'size'] as const) {
      database({ failing });
      const response = await call('');
      expect(response.status, failing).toBe(403);
    }
  });

  it('shows a breaker ready for its test call, and leaves the call to a turn (Phase 10)', async () => {
    database({});
    const at = Date.now() - BREAKER.cooldownMs - 1_000;
    const failed = { model: GROQ, outcome: 'failed' as const, at };
    await coordinatorHealth(env).report({ calls: [failed, failed, failed], settlements: [] }, 't');

    for (let opened = 0; opened < 2; opened += 1) {
      const overview = AdminOverviewSchema.parse(await (await call('')).json());
      expect(overview.models.find((model) => model.id === GROQ)?.breaker).toBe('half_open');
    }
    const { models } = await coordinator().snapshot(['groq']);
    expect(models.find((reading) => reading.id === GROQ)?.health.breaker).toBe('half_open');
  });

  it('refuses a reply that breaks the contract', async () => {
    database({ stats: [{ ...STAT, requests: -1 }] });
    const response = await call('');
    expect(response.status).toBe(500);
  });
});

describe('a model as the admin page shows it', () => {
  const NOW = Date.parse('2026-12-15T10:00:00Z');
  const model = MODELS.find((entry) => entry.id === GROQ);
  if (model === undefined) throw new Error('Groq’s model is in the registry');
  const shown = (snapshot: Partial<typeof NO_HEALTH>) =>
    adminModel(model, {
      configured: true,
      switch: undefined,
      snapshot: { ...NO_HEALTH, ...snapshot },
      now: NOW,
    });

  it('reads nothing into a model with no calls yet', () => {
    expect(shown({})).toMatchObject({
      enabled: true,
      switchedAt: null,
      breaker: 'closed',
      successRate: null,
      latencyMs: null,
      headroom: 1,
      exhaustedUntil: null,
    });
  });

  it('gives its breaker, success rate and latency, rounded and kept in range', () => {
    const health = (value: object) => new Map([[GROQ, value]]) as typeof NO_HEALTH.health;
    expect(
      shown({ health: health({ breaker: 'half_open', successRate: 0.876, latencyMs: 419.6 }) }),
    ).toMatchObject({ breaker: 'half_open', successRate: 0.876, latencyMs: 420 });
    expect(
      shown({ health: health({ breaker: 'open', successRate: 1.2, latencyMs: -5 }) }),
    ).toMatchObject({ breaker: 'open', successRate: 1, latencyMs: 0 });
    expect(shown({ health: health({ breaker: 'closed', successRate: -0.1 }) }).successRate).toBe(0);
  });

  it('says until when a used-up limit holds, and nothing once that has passed', () => {
    const quota = (value: object) => new Map([[GROQ, value]]) as typeof NO_HEALTH.quota;
    expect(shown({ quota: quota({ headroom: 0, exhaustedUntil: NOW + 60_000 }) })).toMatchObject({
      headroom: 0,
      exhaustedUntil: new Date(NOW + 60_000).toISOString(),
    });
    expect(
      shown({ quota: quota({ headroom: 0.5, exhaustedUntil: NOW - 1 }) }).exhaustedUntil,
    ).toBeNull();
    expect(shown({ quota: quota({ headroom: 1.5 }) }).headroom).toBe(1);
  });
});

describe('switchedOffModels', () => {
  it('reads the models switched off, with the caller’s token', async () => {
    const requests = interceptFetch(() => json([{ model_id: GROQ }]));
    const off = await switchedOffModels(userDb(env, member), TRACE_ID);
    expect([...off]).toEqual([GROQ]);
    expectAsUser(requests[0], member);
    expect(requests[0]?.url.searchParams.get('enabled')).toBe('eq.false');
  });

  it('counts every model as on when the switches can’t be read', async () => {
    interceptFetch(() => json({ code: 'XX000', message: 'internal' }, { status: 500 }));
    const off = await switchedOffModels(userDb(env, member), TRACE_ID);
    expect(off.size).toBe(0);
  });
});

describe('POST /api/v1/admin/model-switches', () => {
  function switches(off: string[]) {
    return interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/model_switches') {
        // As PostgREST would: only the rows asked for.
        if (request.url.searchParams.get('enabled') !== 'eq.false') return json([]);
        return json(off.map((model_id) => ({ model_id })));
      }
      if (request.url.pathname === '/rest/v1/rpc/switch_model') return json(null);
      return unexpected(request);
    });
  }

  it('switches a model off as the administrator', async () => {
    const requests = switches([]);
    const response = await call('/model-switches', {
      method: 'POST',
      body: { modelId: GROQ_SMALL, enabled: false },
    });

    expect(response.status).toBe(200);
    expect(ModelSwitchSchema.parse(await response.json())).toEqual({
      modelId: GROQ_SMALL,
      enabled: false,
    });
    const rpc = requests.find((r) => r.url.pathname === '/rest/v1/rpc/switch_model');
    expectAsUser(rpc, admin);
    expect(JSON.parse(rpc?.body ?? '{}')).toEqual({ p_model_id: GROQ_SMALL, p_enabled: false });
  });

  it('switches one on again without asking which are off', async () => {
    const requests = switches([GROQ, GROQ_SMALL]);
    const response = await call('/model-switches', {
      method: 'POST',
      body: { modelId: GROQ, enabled: true },
    });
    expect(response.status).toBe(200);
    expect(requests.map((r) => r.url.pathname)).toEqual(['/rest/v1/rpc/switch_model']);
  });

  it('keeps the last model that can be called on', async () => {
    // Groq's other model is off. Gemini's are on, but have no key here: no help.
    const requests = switches([GROQ]);
    const response = await call('/model-switches', {
      method: 'POST',
      body: { modelId: GROQ_SMALL, enabled: false },
    });
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({ code: 'conflict', message: KEEP_ONE_ON });
    expect(requests.some((r) => r.url.pathname === '/rest/v1/rpc/switch_model')).toBe(false);
  });

  it('refuses a model the registry doesn’t have, or a body with more in it', async () => {
    const requests = interceptFetch(unexpected);
    const unknown = await call('/model-switches', {
      method: 'POST',
      body: { modelId: 'groq:retired-model', enabled: false },
    });
    expect(unknown.status).toBe(404);
    expect(await errorOf(unknown)).toMatchObject({ message: UNKNOWN_SWITCH_MODEL });

    for (const body of [
      { modelId: GROQ, enabled: 'no' },
      { modelId: GROQ },
      { modelId: GROQ, enabled: false, changedBy: 'someone' },
    ]) {
      const response = await call('/model-switches', { method: 'POST', body });
      expect(response.status).toBe(400);
    }
    expect(requests).toEqual([]);
  });

  it('switches nothing, rather than guess, when it can’t read which models are off', async () => {
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/model_switches'
        ? json({ code: '42501', message: 'permission denied' }, { status: 403 })
        : unexpected(request),
    );
    const response = await call('/model-switches', {
      method: 'POST',
      body: { modelId: GROQ_SMALL, enabled: false },
    });
    expect(response.status).toBe(403);
    expect(requests.some((r) => r.url.pathname === '/rest/v1/rpc/switch_model')).toBe(false);
  });

  it('passes on the database’s refusal', async () => {
    interceptFetch((request) =>
      request.url.pathname === '/rest/v1/rpc/switch_model'
        ? json({ code: '42501', message: 'new row violates row-level security' }, { status: 403 })
        : request.url.pathname === '/rest/v1/model_switches'
          ? json([])
          : unexpected(request),
    );
    const response = await call('/model-switches', {
      method: 'POST',
      body: { modelId: GROQ_SMALL, enabled: false },
    });
    expect(response.status).toBe(403);
  });
});
