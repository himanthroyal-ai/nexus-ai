import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { HealthResponseSchema } from '@nexus/shared';
import type { AppEnv } from '../types';

export const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['System'],
  summary: 'Liveness check',
  description:
    'Returns 200 while the Worker is running. It does not touch the database or any model ' +
    'provider, so it costs no quota.',
  responses: {
    200: {
      description: 'The API is running.',
      content: { 'application/json': { schema: HealthResponseSchema } },
    },
  },
});

export function registerHealthRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(healthRoute, (c) =>
    c.json(
      {
        status: 'ok',
        service: 'nexus-api',
        version: c.env.APP_VERSION,
        environment: c.var.environment,
        time: new Date().toISOString(),
      },
      200,
    ),
  );
}
