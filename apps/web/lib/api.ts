import {
  DailyUsageSchema,
  DELETE_ACCOUNT_CONFIRMATION,
  DeviceSessionListSchema,
  ErrorEnvelopeSchema,
  HealthResponseSchema,
  MeResponseSchema,
  PreferencesSchema,
  ProfileSchema,
  UsageHistorySchema,
  type DailyUsage,
  type DeviceSession,
  type UsageHistory,
  type ErrorBody,
  type HealthResponse,
  type MeResponse,
  type OnboardingRequest,
  type Preferences,
  type PreferencesPatch,
  type Profile,
  type ProfilePatch,
} from '@nexus/shared';
import { isAuthRetryableFetchError } from '@supabase/auth-js';
import { z } from 'zod';
import { authClient } from './auth';
import { API_ORIGIN } from './config';

/**
 * What to tell the user of a failed call that came back without the API's error envelope
 * (Phase 12): an outage in front of the API (Cloudflare's own error page, a gateway timeout)
 * or a reply this page can't read. The status alone says nothing to a person.
 */
export function statusMessage(status: number): string {
  if (status === 429) return 'Too many requests just now. Wait a moment, then try again.';
  if (status === 502 || status === 503 || status === 504) {
    return 'NEXUS AI can’t be reached right now. Try again in a moment.';
  }
  if (status >= 500) return 'Something went wrong on our side. Try again in a moment.';
  if (status === 404) return 'That couldn’t be found. It may have been deleted.';
  return `That request couldn’t be completed (error ${String(status)}). Reload the page and try again.`;
}

/** A reply this page can't read: most often, the page is older than the API. */
export const UNREADABLE_REPLY =
  'NEXUS AI sent back something this page can’t read. Reload the page to get the latest version.';

/** A failed API call. `body` is the server's error envelope when one was returned. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly body: ErrorBody | null;

  constructor(status: number, body: ErrorBody | null, message?: string) {
    super(message ?? body?.message ?? statusMessage(status));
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

export interface SendOptions extends RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is, with its own type, instead of a JSON body (a recording). */
  upload?: Blob;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Sends one request and validates the JSON reply against `schema`, so a contract mismatch
 * fails loudly here instead of deep inside the UI.
 */
async function send<T>(
  path: string,
  schema: z.ZodType<T>,
  options: SendOptions,
  accessToken?: string,
): Promise<T> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const headers: Record<string, string> = { accept: 'application/json' };
  let body: BodyInit | undefined;
  if (options.upload) {
    headers['content-type'] = options.upload.type;
    body = options.upload;
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (accessToken !== undefined) headers.authorization = `Bearer ${accessToken}`;

  const response = await fetch(`${API_ORIGIN}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(body === undefined ? {} : { body }),
    signal,
  });

  const payload: unknown =
    response.status === 204 ? undefined : await response.json().catch(() => null);

  if (!response.ok) {
    const envelope = ErrorEnvelopeSchema.safeParse(payload);
    throw new ApiError(response.status, envelope.success ? envelope.data.error : null);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    // The path is for whoever reads the console, not for the person using the page.
    console.warn('unexpected_response_shape', path);
    throw new ApiError(response.status, null, UNREADABLE_REPLY);
  }
  return parsed.data;
}

/** GETs a public JSON resource. */
export function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  return send(path, schema, { ...options, method: 'GET' });
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

async function currentAccessToken(): Promise<string> {
  // Refreshes the token first when it is about to expire.
  const { data, error } = await authClient().getSession();
  if (error) throw error;
  if (!data.session) throw new ApiError(401, null, 'Sign in to continue.');
  return data.session.access_token;
}

/**
 * Runs `call` with the signed-in user's access token. When the API refuses the token (for
 * example because this device's clock is off), the session is refreshed once and the call
 * repeated; a 401 means nothing ran on the server, so repeating is safe. If the token is still
 * refused, this device signs out, which sends the user back to the sign-in page.
 */
async function asUser<T>(call: (accessToken: string) => Promise<T>): Promise<T> {
  const accessToken = await currentAccessToken();
  try {
    return await call(accessToken);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
  }

  const { data, error } = await authClient().refreshSession();
  // Offline or the auth server is down: keep the session and let the caller offer a retry.
  if (error && isAuthRetryableFetchError(error)) throw error;
  if (data.session) {
    try {
      return await call(data.session.access_token);
    } catch (retryError) {
      if (!isUnauthorized(retryError)) throw retryError;
    }
  }

  await authClient()
    .signOut({ scope: 'local' })
    .catch(() => undefined);
  throw new ApiError(401, null, 'Your session has ended. Sign in again.');
}

/** Calls an endpoint as the signed-in user and validates the JSON reply against `schema`. */
export function apiRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  options: SendOptions = {},
): Promise<T> {
  return asUser((accessToken) => send(path, schema, options, accessToken));
}

/** How long a streamed answer may take to start: the turn is saved before the stream opens. */
const STREAM_CONNECT_TIMEOUT_MS = 30_000;

/**
 * POSTs, as the signed-in user, to an endpoint that answers with server-sent events, and
 * returns the response once its headers arrive. A refusal is thrown as an ApiError carrying the
 * server's error envelope. Only connecting is timed: the stream itself can run for minutes.
 */
export function apiEventStream(
  path: string,
  options: { body?: unknown; signal?: AbortSignal } = {},
): Promise<Response> {
  return asUser(async (accessToken) => {
    const connect = new AbortController();
    const timer = setTimeout(() => {
      connect.abort(new DOMException('The server took too long to answer.', 'TimeoutError'));
    }, STREAM_CONNECT_TIMEOUT_MS);
    const signal = options.signal
      ? AbortSignal.any([options.signal, connect.signal])
      : connect.signal;
    try {
      const response = await fetch(`${API_ORIGIN}${path}`, {
        method: 'POST',
        headers: {
          accept: 'text/event-stream',
          authorization: `Bearer ${accessToken}`,
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal,
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const envelope = ErrorEnvelopeSchema.safeParse(payload);
        throw new ApiError(response.status, envelope.success ? envelope.data.error : null);
      }
      return response;
    } finally {
      clearTimeout(timer);
    }
  });
}

export function fetchHealth(options?: RequestOptions): Promise<HealthResponse> {
  return apiGet('/api/v1/health', HealthResponseSchema, { timeoutMs: 5_000, ...options });
}

export function fetchMe(options?: RequestOptions): Promise<MeResponse> {
  return apiRequest('/api/v1/me', MeResponseSchema, options);
}

/** Today's answers against the daily cap, which shrinks while the free models run low. */
export function fetchUsage(options?: RequestOptions): Promise<DailyUsage> {
  return apiRequest('/api/v1/me/usage', DailyUsageSchema, options);
}

export function completeOnboarding(
  body: OnboardingRequest,
  options?: RequestOptions,
): Promise<MeResponse> {
  return apiRequest('/api/v1/me/onboarding', MeResponseSchema, {
    ...options,
    method: 'POST',
    body,
  });
}

/** A gathered data download: the file, and the name to save it as. */
export interface DataDownload {
  readonly blob: Blob;
  readonly filename: string;
}

/** A large account's data can take a while to gather and arrive. */
const EXPORT_TIMEOUT_MS = 60_000;

/** The name the server gives the file, or one like it when its header can't be read. */
function downloadName(disposition: string | null, now: Date): string {
  const given = /filename="([\w.-]+)"/u.exec(disposition ?? '')?.[1];
  return given ?? `nexus-ai-data-${now.toISOString().slice(0, 10)}.json`;
}

/** Everything NEXUS holds about the signed-in user, as a JSON file to save. */
export function downloadMyData(options: RequestOptions = {}): Promise<DataDownload> {
  return asUser(async (accessToken) => {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? EXPORT_TIMEOUT_MS);
    const response = await fetch(`${API_ORIGIN}/api/v1/me/export`, {
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      const envelope = ErrorEnvelopeSchema.safeParse(payload);
      throw new ApiError(response.status, envelope.success ? envelope.data.error : null);
    }
    return {
      blob: await response.blob(),
      filename: downloadName(response.headers.get('content-disposition'), new Date()),
    };
  });
}

/**
 * Deletes the signed-in user's account and everything in it. The server refuses with
 * `recent_sign_in_required` when the last sign-in is too old.
 */
export async function deleteMyAccount(options: RequestOptions = {}): Promise<void> {
  await apiRequest('/api/v1/me', z.undefined(), {
    ...options,
    method: 'DELETE',
    body: { confirmation: DELETE_ACCOUNT_CONFIRMATION },
  });
}

/** The last 30 days of use, against the daily limits (the Usage page). */
export function fetchUsageHistory(options?: RequestOptions): Promise<UsageHistory> {
  return apiRequest('/api/v1/me/usage/history', UsageHistorySchema, options);
}

/** The devices signed in to the account, this one first. */
export async function fetchDevices(options?: RequestOptions): Promise<DeviceSession[]> {
  const { sessions } = await apiRequest('/api/v1/me/sessions', DeviceSessionListSchema, options);
  return sessions;
}

/** Saves the display name (blank clears it) and the time zone. */
export function updateProfile(patch: ProfilePatch, options?: RequestOptions): Promise<Profile> {
  return apiRequest('/api/v1/me/profile', ProfileSchema, {
    ...options,
    method: 'PATCH',
    body: patch,
  });
}

export function updatePreferences(
  patch: PreferencesPatch,
  options?: RequestOptions,
): Promise<Preferences> {
  return apiRequest('/api/v1/me/preferences', PreferencesSchema, {
    ...options,
    method: 'PATCH',
    body: patch,
  });
}
