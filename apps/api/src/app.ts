import { OpenAPIHono } from '@hono/zod-openapi';
import { onError, onNotFound, validationHook } from './errors';
import type { AuthOptions } from './middleware/auth';
import { devCors } from './middleware/dev-cors';
import { requestContext } from './middleware/request-context';
import { apiSecurityHeaders } from './middleware/security-headers';
import { conversationRoutes } from './routes/conversations';
import { registerHealthRoutes } from './routes/health';
import { meRoutes } from './routes/me';
import type { AppEnv } from './types';

export const OPENAPI_PATH = '/api/v1/openapi.json';

export interface AppOptions {
  /** Token verification settings; tests pass their own signing keys. */
  auth?: AuthOptions;
}

export function createApp(options: AppOptions = {}): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });

  app.use('*', requestContext());
  app.use('/api/*', apiSecurityHeaders());
  app.use('/api/*', devCors());

  const v1 = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });
  registerHealthRoutes(v1);
  // Each of these routers requires a verified access token for every route it serves.
  v1.route('/me', meRoutes(options.auth));
  v1.route('/conversations', conversationRoutes(options.auth));
  app.route('/api/v1', v1);

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'A Supabase access token (ES256), as issued at sign-in.',
  });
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
