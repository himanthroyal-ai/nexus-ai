import type { MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from '../types';

/**
 * In production the UI and API share one origin, so no CORS headers are sent at all.
 * `pnpm dev` runs the Next dev server on another port; only then, and only for that exact
 * origin, are cross-origin calls allowed.
 */
export function devCors(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const origin = c.env.DEV_WEB_ORIGIN;
    if (c.var.environment !== 'development' || !origin) {
      await next();
      return;
    }
    return cors({
      origin,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['authorization', 'content-type', 'traceparent'],
      exposeHeaders: ['x-trace-id'],
      maxAge: 600,
    })(c, next);
  };
}
