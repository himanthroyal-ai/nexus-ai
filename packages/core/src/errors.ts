import {
  ERROR_HTTP_STATUS,
  RETRYABLE_ERROR_CODES,
  type ErrorCode,
  type ErrorEnvelope,
} from '@nexus/shared';

export const INTERNAL_ERROR_MESSAGE = 'Something went wrong on our side. Please try again.';

/**
 * An expected, user-facing failure. `message` is shown to users, so it must never contain
 * secrets, stack traces, raw provider output or other users' data.
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { cause?: unknown; retryable?: boolean },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.status = ERROR_HTTP_STATUS[code];
    this.retryable = options?.retryable ?? RETRYABLE_ERROR_CODES.has(code);
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/**
 * Converts any thrown value into the public error envelope.
 * Unknown errors become a generic `internal` error: their details belong in logs, not responses.
 */
export function toErrorEnvelope(
  error: unknown,
  traceId: string,
): { status: number; body: ErrorEnvelope } {
  if (isAppError(error)) {
    return {
      status: error.status,
      body: {
        error: { code: error.code, message: error.message, traceId, retryable: error.retryable },
      },
    };
  }
  return {
    status: ERROR_HTTP_STATUS.internal,
    body: {
      error: { code: 'internal', message: INTERNAL_ERROR_MESSAGE, traceId, retryable: true },
    },
  };
}
