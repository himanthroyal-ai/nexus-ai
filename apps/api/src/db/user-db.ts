import { supabaseSettings } from '../config';
import { dbFetch } from '../waits';
import { postgrest, type Db } from './client';

/**
 * Database access as the signed-in user. PostgREST receives the user's own access token, so
 * Row Level Security decides what every query can see or change, even if API code has a bug
 * (ARCHITECTURE ADR-006).
 */
export function userDb(env: Cloudflare.Env, accessToken: string): Db {
  const { url, publishableKey } = supabaseSettings(env);
  return postgrest(url, { apikey: publishableKey, authorization: `Bearer ${accessToken}` });
}

/** An export can take longer than other calls; the database ends it at its own timeout. */
const EXPORT_TIMEOUT_MS = 30_000;

/**
 * Everything the user's own token can read about them, as `export_my_data` builds it: the raw
 * response, so its JSON passes through without being parsed (a Worker's CPU time is limited).
 */
export function exportMyData(env: Cloudflare.Env, accessToken: string): Promise<Response> {
  const { url, publishableKey } = supabaseSettings(env);
  return dbFetch(`${url}/rest/v1/rpc/export_my_data`, {
    method: 'POST',
    headers: {
      apikey: publishableKey,
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
  });
}
