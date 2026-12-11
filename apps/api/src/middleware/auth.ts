import { AppError } from '@nexus/core';
import type { Context, MiddlewareHandler } from 'hono';
import type { JWTVerifyGetKey } from 'jose';
import { InvalidTokenError, projectKeySet, verifyAccessToken } from '../auth/jwt';
import { supabaseSettings } from '../config';
import { errorResponse } from '../errors';
import { log, serializeError } from '../log';
import type { AuthedEnv } from '../types';

export interface AuthOptions {
  /** Signing keys for an issuer. Tests pass a local key set; by default the JWKS is fetched. */
  keySet?: (issuer: string) => JWTVerifyGetKey;
}

// Three base64url parts: header.payload.signature.
const BEARER = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/;

type RejectReason = 'missing' | 'expired' | 'invalid';

function unauthorized(c: Context<AuthedEnv>, reason: RejectReason): Response {
  log('info', 'auth_rejected', { traceId: c.var.traceId, reason });
  const message =
    reason === 'expired' ? 'Your session has expired. Sign in again.' : 'Sign in to continue.';
  const response = errorResponse(c, new AppError('unauthorized', message));
  // RFC 6750 §3: name the scheme, and say so when a token was sent but refused.
  response.headers.set(
    'www-authenticate',
    reason === 'missing' ? 'Bearer' : 'Bearer error="invalid_token"',
  );
  return response;
}

/**
 * Lets a request through only with a valid Supabase access token (SECURITY §2) and puts the
 * verified caller in `c.var.user`. Routes behind it trust that id and nothing from the request.
 */
export function requireUser(options: AuthOptions = {}): MiddlewareHandler<AuthedEnv> {
  const keySetFor = options.keySet ?? projectKeySet;
  return async (c, next) => {
    const token = BEARER.exec(c.req.header('authorization') ?? '')?.[1];
    if (token === undefined) return unauthorized(c, 'missing');

    const { issuer } = supabaseSettings(c.env);
    try {
      c.set('user', await verifyAccessToken(token, keySetFor(issuer), issuer));
    } catch (error) {
      if (error instanceof InvalidTokenError) return unauthorized(c, error.reason);
      log('error', 'auth_keys_unavailable', {
        traceId: c.var.traceId,
        error: serializeError(error),
      });
      throw new AppError(
        'provider_unavailable',
        'Sign-in is temporarily unavailable. Please try again.',
        { cause: error },
      );
    }
    await next();
    return undefined;
  };
}
