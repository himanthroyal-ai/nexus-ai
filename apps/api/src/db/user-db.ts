import { supabaseSettings } from '../config';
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
