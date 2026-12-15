import { z } from 'zod';

/** Every error the API can return. Clients branch on `code`, never on `message`. */
export const ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'forbidden',
  /** The action needs a sign-in in the last few minutes (deleting the account): sign in again. */
  'recent_sign_in_required',
  /** The sign-in still needs the code from the user's authenticator app (two-factor). */
  'second_factor_required',
  'not_found',
  'conflict',
  'payload_too_large',
  /** The body is not in a type the route takes: JSON, or a recording's audio type. */
  'unsupported_media_type',
  'rate_limited',
  'quota_exhausted',
  'provider_unavailable',
  'internal',
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ERROR_HTTP_STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  recent_sign_in_required: 403,
  second_factor_required: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  quota_exhausted: 429,
  provider_unavailable: 503,
  internal: 500,
} as const satisfies Record<ErrorCode, number>;

/** Codes where retrying the same request later can succeed. */
export const RETRYABLE_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'rate_limited',
  'quota_exhausted',
  'provider_unavailable',
  'internal',
]);

export const ErrorBodySchema = z.object({
  code: ErrorCodeSchema,
  /** User-safe text. Never contains stack traces, secrets or raw provider output. */
  message: z.string().min(1),
  /** Correlates the response with server logs. */
  traceId: z.string(),
  retryable: z.boolean(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const ErrorEnvelopeSchema = z.object({ error: ErrorBodySchema });
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;
