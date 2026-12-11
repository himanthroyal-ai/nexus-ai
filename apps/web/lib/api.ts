import {
  ErrorEnvelopeSchema,
  HealthResponseSchema,
  type ErrorBody,
  type HealthResponse,
} from '@nexus/shared';
import type { z } from 'zod';
import { API_ORIGIN } from './config';

/** A failed API call. `body` is the server's error envelope when one was returned. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly body: ErrorBody | null;

  constructor(status: number, body: ErrorBody | null, message?: string) {
    super(message ?? body?.message ?? `Request failed with status ${String(status)}`);
    this.status = status;
    this.body = body;
  }

  get retryable(): boolean {
    return this.body?.retryable ?? this.status >= 500;
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Abort the request after this many milliseconds (default 10 s). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * GETs a JSON resource and validates it against `schema`, so a contract mismatch fails loudly
 * here instead of deep inside the UI.
 */
export async function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const response = await fetch(`${API_ORIGIN}${path}`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal,
  });

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const envelope = ErrorEnvelopeSchema.safeParse(payload);
    throw new ApiError(response.status, envelope.success ? envelope.data.error : null);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError(response.status, null, `Unexpected response shape from ${path}`);
  }
  return parsed.data;
}

export function fetchHealth(options?: RequestOptions): Promise<HealthResponse> {
  return apiGet('/api/v1/health', HealthResponseSchema, { timeoutMs: 5_000, ...options });
}
