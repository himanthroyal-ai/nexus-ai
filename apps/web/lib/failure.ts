import { ApiError } from './api';

/*
 * Why a request failed, for the screens' error states (UI_DESIGN: every screen's error,
 * quota-exhausted and offline states). The server's error envelope carries a trace id, shown
 * so a report can be matched with the logs.
 */

export type FailureKind = 'offline' | 'unreachable' | 'timeout' | 'quota' | 'other';

export function failureKind(error: unknown, online: boolean): FailureKind {
  if (!online) return 'offline';
  if (error instanceof ApiError) {
    // Both limits, the day's (quota_exhausted) and the minute's (rate_limited), are a 429.
    return error.status === 429 ? 'quota' : 'other';
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout';
  // fetch rejects with a TypeError when the server can't be reached at all.
  if (error instanceof TypeError) return 'unreachable';
  return 'other';
}

/** What to do about a failure, in a sentence; null when there is nothing more to say. */
export function failureDetail(error: unknown, online: boolean): string | null {
  switch (failureKind(error, online)) {
    case 'offline':
      return 'You’re offline. Try again once you’re connected.';
    case 'unreachable':
      return 'NEXUS can’t be reached. Check your connection and try again.';
    case 'timeout':
      return 'NEXUS took too long to respond. Try again in a moment.';
    case 'quota':
      // The server's own words say which limit, and when it starts again.
      return error instanceof ApiError && error.body !== null
        ? error.body.message
        : 'A usage limit was reached. Try again later.';
    case 'other':
      return null;
  }
}

/** The server's trace id for a failed request, when it sent one. */
export function traceIdOf(error: unknown): string | null {
  return error instanceof ApiError ? (error.body?.traceId ?? null) : null;
}
