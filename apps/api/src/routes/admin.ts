import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AppError, PROVIDERS, type ModelInfo } from '@nexus/core';
import { LATEST_EVALUATIONS } from '@nexus/eval/latest';
import {
  ADMIN_STAT_DAYS,
  AdminOverviewSchema,
  DATABASE_LIMIT_BYTES,
  ModelSwitchSchema,
  type AdminModel,
  type AdminModelStat,
  type AdminOverview,
} from '@nexus/shared';
import type { MiddlewareHandler } from 'hono';
import { dbFailure } from '../db/errors';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { log } from '../log';
import { requireUser, type AuthOptions } from '../middleware/auth';
import { modelChoices } from '../providers';
import { modelHealth, type HealthSnapshot } from '../routing/health';
import type { AuthedEnv } from '../types';
import { BEARER, errorContent, FORBIDDEN, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

export const ADMIN_ONLY = 'This is for administrators only.';
export const UNKNOWN_SWITCH_MODEL = 'There is no model with that id on this server.';
export const KEEP_ONE_ON = 'Keep at least one model on: with none, nobody can chat.';

/** A row of admin_model_stats. */
const StatRowSchema = z.object({
  provider_id: z.string(),
  model_id: z.string(),
  requests: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  p50_latency_ms: z.number().int().nonnegative().nullable(),
  p95_latency_ms: z.number().int().nonnegative().nullable(),
});

const DaysSchema = z.coerce
  .number()
  .int()
  .refine((days) => (ADMIN_STAT_DAYS as readonly number[]).includes(days), {
    error: `Choose ${ADMIN_STAT_DAYS.join(', ')} days.`,
  })
  .default(7);

export const adminOverviewRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Admin'],
  summary: 'The admin page',
  description:
    'For administrators only (app_metadata.role = admin in the sign-in token): every model ' +
    'with its health, what is left of its free allowance today and whether it is switched ' +
    'on; each model’s calls, errors and p50/p95 latency over the last days; the database’s ' +
    'size against the free plan’s 500 MB; and the latest evaluation results.',
  security: BEARER,
  request: { query: z.object({ days: DaysSchema }) },
  responses: {
    200: {
      description: 'Everything the admin page shows.',
      content: { 'application/json': { schema: AdminOverviewSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...FORBIDDEN,
  },
});

export const switchModelRoute = createRoute({
  method: 'post',
  path: '/model-switches',
  tags: ['Admin'],
  summary: 'Switch a model off or on',
  description:
    'For administrators only. A model switched off is never routed to, and can’t be chosen; ' +
    'conversations that chose it are answered by another, and told so. One must stay on. ' +
    'Each switch is written to the audit log.',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: ModelSwitchSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The model, as switched.',
      content: { 'application/json': { schema: ModelSwitchSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...FORBIDDEN,
    ...NOT_FOUND,
    409: { description: 'It is the last model on.', content: errorContent },
  },
});

/**
 * Only a token that says its user is an administrator gets past. The token is verified first
 * (requireUser), and only the server's secret key can set app_metadata; the database checks
 * the same claim again, with the session, for everything it gives.
 */
function requireAdmin(): MiddlewareHandler<AuthedEnv> {
  return async (c, next) => {
    if (!c.var.user.isAdmin) throw new AppError('forbidden', ADMIN_ONLY);
    await next();
  };
}

/** /api/v1/admin: the admin page (Phase 9). Every query runs with the caller's own token. */
export function adminRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));
  app.use('*', requireAdmin());

  app.openapi(adminOverviewRoute, async (c) => {
    const { user, traceId } = c.var;
    const { days } = c.req.valid('query');
    const choices = modelChoices(c.env);
    const db = userDb(c.env, user.accessToken);
    const [snapshot, switches, stats, size] = await Promise.all([
      // The overview calls no model, so it leaves a breaker's probe for the next turn.
      modelHealth(c.env).snapshot(traceId, choices.available, { probe: false }),
      db.from('model_switches').select('model_id, enabled, changed_at'),
      db.rpc('admin_model_stats', { p_days: days }),
      db.rpc('admin_database_size'),
    ]);
    if (switches.error) throw dbFailure(switches.error, switches.status);
    if (stats.error) throw dbFailure(stats.error, stats.status);
    if (size.error) throw dbFailure(size.error, size.status);

    const switched = new Map(switches.data.map((row) => [row.model_id, row]));
    const now = Date.now();
    const overview: AdminOverview = {
      models: choices.models.map((model) =>
        adminModel(model, {
          configured: choices.available.has(model.provider),
          switch: switched.get(model.id),
          snapshot,
          now,
        }),
      ),
      capacityLeft: clampShare(snapshot.capacityLeft),
      stats: {
        days,
        models: z
          .array(StatRowSchema)
          .parse(stats.data)
          .map((row): AdminModelStat => ({
            provider: row.provider_id,
            model: row.model_id,
            requests: row.requests,
            errors: row.errors,
            p50LatencyMs: row.p50_latency_ms,
            p95LatencyMs: row.p95_latency_ms,
          })),
      },
      database: {
        bytes: z.number().int().nonnegative().parse(size.data),
        limitBytes: DATABASE_LIMIT_BYTES,
      },
      evaluations: LATEST_EVALUATIONS.map((evaluation) => ({
        id: evaluation.id,
        name: evaluation.name,
        date: evaluation.date,
        report: `packages/eval/reports/${evaluation.report}`,
        measures: evaluation.measures.map((measure) => ({ ...measure })),
      })),
    };
    return c.json(overview, 200);
  });

  app.openapi(switchModelRoute, async (c) => {
    const { user, traceId } = c.var;
    const { modelId, enabled } = c.req.valid('json');
    const choices = modelChoices(c.env);
    if (!choices.models.some((model) => model.id === modelId)) {
      throw new AppError('not_found', UNKNOWN_SWITCH_MODEL);
    }
    const db = userDb(c.env, user.accessToken);
    if (!enabled) {
      const switches = await db.from('model_switches').select('model_id').eq('enabled', false);
      if (switches.error) throw dbFailure(switches.error, switches.status);
      const off = new Set(switches.data.map((row) => row.model_id));
      const othersOn = choices.models.some(
        (model) =>
          model.id !== modelId && choices.available.has(model.provider) && !off.has(model.id),
      );
      if (!othersOn) throw new AppError('conflict', KEEP_ONE_ON);
    }
    const { error, status } = await db.rpc('switch_model', {
      p_model_id: modelId,
      p_enabled: enabled,
    });
    if (error) throw dbFailure(error, status);
    // Who switched it is in the audit log; the log here says what changed.
    log('info', 'model_switched', { traceId, model: modelId, enabled });
    return c.json({ modelId, enabled }, 200);
  });

  return app;
}

/** A registry model as the admin page shows it, from the health snapshot and its switch. */
export function adminModel(
  model: ModelInfo,
  context: {
    readonly configured: boolean;
    readonly switch: { readonly enabled: boolean; readonly changed_at: string } | undefined;
    readonly snapshot: HealthSnapshot;
    readonly now: number;
  },
): AdminModel {
  const health = context.snapshot.health.get(model.id);
  const quota = context.snapshot.quota.get(model.id);
  const until =
    quota?.exhaustedUntil !== undefined && quota.exhaustedUntil > context.now
      ? new Date(quota.exhaustedUntil).toISOString()
      : null;
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    providerName: PROVIDERS[model.provider].name,
    configured: context.configured,
    enabled: context.switch?.enabled ?? true,
    switchedAt: context.switch ? new Date(context.switch.changed_at).toISOString() : null,
    breaker: health?.breaker ?? 'closed',
    successRate: health?.successRate === undefined ? null : clampShare(health.successRate),
    latencyMs: health?.latencyMs === undefined ? null : Math.max(0, Math.round(health.latencyMs)),
    headroom: clampShare(quota?.headroom ?? 1),
    exhaustedUntil: until,
  };
}

function clampShare(value: number): number {
  return Math.min(1, Math.max(0, value));
}
