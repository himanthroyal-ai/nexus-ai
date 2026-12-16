import { PostgrestClient } from '@supabase/postgrest-js';
import { dbFetch } from '../waits';
import type { Database } from './database.types';

export type Db = PostgrestClient<Database>;

/** A stalled database call fails after this long instead of holding the request open. */
const DB_TIMEOUT_MS = 10_000;

/**
 * A PostgREST client for the project's Data API. Retries are off: an API request fails fast
 * with a retryable error and the client decides whether to try again.
 */
export function postgrest(projectUrl: string, headers: Record<string, string>): Db {
  return new PostgrestClient<Database>(`${projectUrl}/rest/v1`, {
    headers,
    timeout: DB_TIMEOUT_MS,
    retry: false,
    // Counted in the request's log line (waits.ts).
    fetch: dbFetch,
  });
}
