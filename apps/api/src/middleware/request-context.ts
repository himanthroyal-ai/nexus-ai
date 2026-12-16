import { continueTrace } from '@nexus/core';
import { EnvironmentSchema, type Environment } from '@nexus/shared';
import type { MiddlewareHandler } from 'hono';
import { log } from '../log';
import type { AppEnv } from '../types';
import { countingWaits, noWaits } from '../waits';

/** Requests this isolate has logged so far. */
let servedHere = 0;

/** Unknown or missing values fall back to production: the most restrictive behaviour. */
export function resolveEnvironment(value: string | undefined): Environment {
  const parsed = EnvironmentSchema.safeParse(value);
  return parsed.success ? parsed.data : 'production';
}

/**
 * First middleware: continues or starts a W3C trace, resolves the environment, returns the
 * trace id in `x-trace-id` and writes one access-log line per request.
 */
export function requestContext(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const startedAt = Date.now();
    const { traceId, spanId, parentId } = continueTrace(c.req.header('traceparent'));
    c.set('traceId', traceId);
    c.set('spanId', spanId);
    c.set('environment', resolveEnvironment(c.env.ENVIRONMENT));

    const waits = noWaits();
    await countingWaits(waits, next);

    c.header('x-trace-id', traceId);
    log('info', 'request', {
      traceId,
      spanId,
      parentId,
      method: c.req.method,
      // The path only: query strings can carry identifiers.
      path: c.req.path,
      status: c.res.status,
      // Workers advance the clock only during I/O, so this is wall time spent waiting on I/O.
      durationMs: Date.now() - startedAt,
      // How many of those waits were on the database, Durable Objects and the signing keys
      // (waits.ts).
      dbCalls: waits.db.calls,
      dbMs: waits.db.ms,
      objectCalls: waits.objects.calls,
      objectMs: waits.objects.ms,
      keyCalls: waits.keys.calls,
      keyMs: waits.keys.ms,
      // 1 for the first request an isolate serves: what a fresh isolate costs shows there.
      isolateRequest: (servedHere += 1),
    });
  };
}
