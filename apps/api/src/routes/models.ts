import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { ModelListSchema } from '@nexus/shared';
import { dbFailure } from '../db/errors';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { requireUser, type AuthOptions } from '../middleware/auth';
import { modelChoices } from '../providers';
import { modelHealth } from '../routing/health';
import { modelOptions } from '../routing/picker';
import { switchedOffModels } from '../routing/switches';
import type { AuthedEnv } from '../types';
import { requestCountry } from './request';
import { BEARER, SIGNED_IN_ERRORS } from './responses';

export const listModelsRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Models'],
  summary: 'The models to choose from',
  description:
    'Each model set up on this server, with its health, its free quota for today (shared by ' +
    'everyone), and whether the signed-in user may choose it. "Auto", the router’s choice, is ' +
    'always available and not listed.',
  security: BEARER,
  responses: {
    200: {
      description: 'The models, in a stable order.',
      content: { 'application/json': { schema: ModelListSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

/** /api/v1/models: what the model picker offers (ARCHITECTURE §7). Requires a valid token. */
export function modelRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(listModelsRoute, async (c) => {
    const { user, traceId } = c.var;
    const choices = modelChoices(c.env);
    const db = userDb(c.env, user.accessToken);
    const [snapshot, preferences, switchedOff] = await Promise.all([
      // The picker calls no model, so it leaves a breaker's probe for the next turn.
      modelHealth(c.env).snapshot(traceId, choices.available, { probe: false }),
      db
        .from('user_preferences')
        .select('allow_training_providers')
        .eq('user_id', user.id)
        .maybeSingle(),
      switchedOffModels(db, traceId),
    ]);
    if (preferences.error) throw dbFailure(preferences.error, preferences.status);
    const models = modelOptions(choices, snapshot, {
      trainingConsent: preferences.data?.allow_training_providers === true,
      country: requestCountry(c.req.raw),
      now: Date.now(),
      switchedOff,
    });
    return c.json({ models }, 200);
  });

  return app;
}
