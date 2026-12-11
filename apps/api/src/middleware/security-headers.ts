import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types';

/** Headers for every API response. Static pages get theirs from apps/web/public/_headers. */
export const API_SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
} as const;

export function apiSecurityHeaders(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) c.header(name, value);
    // API responses are per-user and live; a route can opt into caching by setting its own.
    if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store');
  };
}
