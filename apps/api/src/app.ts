import { OpenAPIHono } from '@hono/zod-openapi';
import { onError, onNotFound, validationHook } from './errors';
import { devCors } from './middleware/dev-cors';
import { requestContext } from './middleware/request-context';
import { apiSecurityHeaders } from './middleware/security-headers';
import { registerHealthRoutes } from './routes/health';
import type { AppEnv } from './types';

export const OPENAPI_PATH = '/api/v1/openapi.json';

export function createApp(): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });

  app.use('*', requestContext());
  app.use('/api/*', apiSecurityHeaders());
  app.use('/api/*', devCors());

  const v1 = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });
  registerHealthRoutes(v1);
  app.route('/api/v1', v1);

  app.doc31(OPENAPI_PATH, (c) => ({
    openapi: '3.1.0',
    info: {
      title: 'NEXUS AI API',
      version: c.env.APP_VERSION,
      description: 'HTTP API of NEXUS AI. Errors use the envelope defined in @nexus/shared.',
    },
  }));

  app.notFound(onNotFound);
  app.onError(onError);
  return app;
}
