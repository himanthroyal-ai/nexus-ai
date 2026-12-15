import { OpenAPIHono } from '@hono/zod-openapi';
import { AppError } from '@nexus/core';
import { SPEECH_LIMITS, SPEECH_PROBLEMS } from '@nexus/shared';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { errorResponse, onError, onNotFound, validationHook } from './errors';
import type { AuthOptions } from './middleware/auth';
import { devCors } from './middleware/dev-cors';
import { requestContext } from './middleware/request-context';
import { apiSecurityHeaders } from './middleware/security-headers';
import { storableText } from './middleware/storable-text';
import { adminRoutes } from './routes/admin';
import { attachmentRoutes } from './routes/attachments';
import { conversationRoutes } from './routes/conversations';
import { documentRoutes } from './routes/documents';
import { registerHealthRoutes } from './routes/health';
import { knowledgeBaseRoutes } from './routes/knowledge-bases';
import { meRoutes } from './routes/me';
import { memoryRoutes } from './routes/memories';
import { modelRoutes } from './routes/models';
import { projectRoutes } from './routes/projects';
import { transcriptionRoutes } from './routes/transcriptions';
import type { AppEnv } from './types';

export const OPENAPI_PATH = '/api/v1/openapi.json';

/** The largest request body the API reads: a full-length message with room for JSON escapes. */
export const MAX_BODY_BYTES = 256 * 1024;
/** Where recordings are sent, with a limit of their own (SPEECH_LIMITS.maxBytes). */
const TRANSCRIPTIONS_PATH = '/api/v1/transcriptions';

export interface AppOptions {
  /** Token verification settings; tests pass their own signing keys. */
  auth?: AuthOptions;
}

export function createApp(options: AppOptions = {}): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });

  app.use('*', requestContext());
  app.use('/api/*', apiSecurityHeaders());
  app.use('/api/*', devCors());
  // Recordings are larger than any other request: up to 4 MB, and refused in their own words.
  const speechLimit: MiddlewareHandler<AppEnv> = bodyLimit({
    maxSize: SPEECH_LIMITS.maxBytes,
    onError: (c) => errorResponse(c, new AppError('payload_too_large', SPEECH_PROBLEMS.too_large)),
  });
  const otherLimit: MiddlewareHandler<AppEnv> = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) =>
      errorResponse(c, new AppError('payload_too_large', 'The request body is too large.')),
  });
  const limitBody: MiddlewareHandler<AppEnv> = (c, next) =>
    c.req.path === TRANSCRIPTIONS_PATH ? speechLimit(c, next) : otherLimit(c, next);
  app.use('/api/*', limitBody);
  // A zero byte or a broken character in any field is refused before the database sees it.
  app.use('/api/*', storableText());

  const v1 = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });
  registerHealthRoutes(v1);
  // Each of these routers requires a verified access token for every route it serves.
  v1.route('/me', meRoutes(options.auth));
  v1.route('/conversations', conversationRoutes(options.auth));
  v1.route('/projects', projectRoutes(options.auth));
  v1.route('/admin', adminRoutes(options.auth));
  v1.route('/models', modelRoutes(options.auth));
  v1.route('/memories', memoryRoutes(options.auth));
  v1.route('/documents', documentRoutes(options.auth));
  v1.route('/attachments', attachmentRoutes(options.auth));
  v1.route('/transcriptions', transcriptionRoutes(options.auth));
  v1.route('/knowledge-bases', knowledgeBaseRoutes(options.auth));
  app.route('/api/v1', v1);

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description:
      'A Supabase access token (ES256), as issued at sign-in. For an account with two-factor ' +
      'sign-in, a token from before the code was entered is refused with 403 ' +
      'second_factor_required.',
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
