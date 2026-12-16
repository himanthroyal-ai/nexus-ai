import { supabaseSettings } from '../config';
import { dbFetch } from '../waits';
import { postgrest, type Db } from './client';

/** A stalled Storage call fails after this long instead of holding the request open. */
const STORAGE_TIMEOUT_MS = 10_000;

function secretKey(env: Cloudflare.Env): string {
  // Typed as a string, but an unset secret is undefined at runtime.
  const key: string | undefined = env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error('Missing setting: SUPABASE_SECRET_KEY must be set');
  return key;
}

/**
 * The secret-key client. It bypasses Row Level Security, so it is quarantined (SECURITY §3.4):
 * only system-repo.ts may import this module, and only this module may read the secret key.
 * eslint.config.mjs enforces both rules.
 */
export function systemDb(env: Cloudflare.Env): Db {
  const { url } = supabaseSettings(env);
  // The gateway maps the secret key to the service role; it is never sent as a bearer token.
  return postgrest(url, { apikey: secretKey(env) });
}

/** Storage requests with the secret key, quarantined like `systemDb`. */
export interface SystemStorage {
  /** The project's Storage API, e.g. https://<ref>.supabase.co/storage/v1 */
  readonly url: string;
  /** A request to `url` + `path`, failing after 10 seconds unless `init.signal` says sooner. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

export function systemStorage(env: Cloudflare.Env): SystemStorage {
  const { url } = supabaseSettings(env);
  const key = secretKey(env);
  const base = `${url}/storage/v1`;
  return {
    url: base,
    fetch(path, init = {}) {
      const headers = new Headers(init.headers);
      headers.set('apikey', key);
      return dbFetch(`${base}${path}`, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(STORAGE_TIMEOUT_MS),
      });
    },
  };
}

/** Auth admin requests with the secret key, quarantined like `systemDb`. */
export interface SystemAuth {
  /**
   * Deletes a user, which deletes every row of theirs (their owner keys cascade). Returns
   * Auth's response: 404 when no such user exists.
   */
  deleteUser(userId: string): Promise<Response>;
}

export function systemAuth(env: Cloudflare.Env): SystemAuth {
  const { url } = supabaseSettings(env);
  const key = secretKey(env);
  return {
    deleteUser(userId) {
      return dbFetch(`${url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: { apikey: key },
        signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
      });
    },
  };
}
