import { AppError, newTraceId, toErrorEnvelope } from '@nexus/core';
import type { ErrorCode } from '@nexus/shared';
import type { Context, ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ZodError } from 'zod';
import { log, serializeError } from './log';
import type { AppEnv } from './types';

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  bad_request: 'The request is invalid.',
  unauthorized: 'Sign in to continue.',
  forbidden: 'You do not have access to this resource.',
  recent_sign_in_required: 'Sign in again first.',
  second_factor_required: 'Enter the code from your authenticator app first.',
  not_found: 'This API route does not exist.',
  conflict: 'The request conflicts with the current state.',
  payload_too_large: 'The request body is too large.',
  unsupported_media_type: 'Send the request body as JSON, with a Content-Type that says so.',
  rate_limited: 'Too many requests. Please wait and try again.',
  quota_exhausted: 'The free quota for this feature is used up for now.',
  provider_unavailable: 'The service is temporarily unavailable. Please try again.',
  internal: 'Something went wrong on our side. Please try again.',
};

const STATUS_TO_CODE: Partial<Record<number, ErrorCode>> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
  503: 'provider_unavailable',
};

/** Hono's own middleware throws HTTPException; map it onto our error codes. */
function fromHttpException(error: HTTPException): unknown {
  const code = STATUS_TO_CODE[error.status];
  return code ? new AppError(code, DEFAULT_MESSAGES[code], { cause: error }) : error;
}

/** Builds the JSON error envelope response; logs anything that is our fault. */
export function errorResponse<E extends AppEnv>(c: Context<E>, error: unknown): Response {
  // requestContext runs first, so the trace id is normally set already.
  const traceId = (c.get('traceId') as string | undefined) ?? newTraceId();
  const normalized = error instanceof HTTPException ? fromHttpException(error) : error;
  const { status, body } = toErrorEnvelope(normalized, traceId);
  if (status >= 500) {
    log('error', 'unhandled_error', { traceId, error: serializeError(error) });
  }
  return c.json(body, status as ContentfulStatusCode);
}

export const onError: ErrorHandler<AppEnv> = (error, c) => errorResponse(c, error);

export const onNotFound: NotFoundHandler<AppEnv> = async (c) => {
  const path = c.req.path;
  if (path === '/api' || path.startsWith('/api/')) {
    return errorResponse(c, new AppError('not_found', DEFAULT_MESSAGES.not_found));
  }
  // With run_worker_first: ["/api/*"] other paths never reach the Worker; if routing changes,
  // hand them to the static assets. Copy the response so later middleware can set headers.
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  return new Response(asset.body, asset);
};

/** Request-validation failures from @hono/zod-openapi routes become `bad_request` envelopes. */
export function validationErrorMessage(error: ZodError): string {
  const details = error.issues
    .slice(0, 3)
    .map(
      (issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'request'}: ${issue.message}`,
    );
  return `Invalid request. ${details.join('; ')}`;
}

export function validationHook<E extends AppEnv>(
  result: { success: true } | { success: false; error: ZodError },
  c: Context<E>,
): Response | undefined {
  if (result.success) return undefined;
  return errorResponse(c, new AppError('bad_request', validationErrorMessage(result.error)));
}
