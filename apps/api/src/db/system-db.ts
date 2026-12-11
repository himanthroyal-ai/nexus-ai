import { supabaseSettings } from '../config';
import { postgrest, type Db } from './client';

/**
 * The secret-key client. It bypasses Row Level Security, so it is quarantined (SECURITY §3.4):
 * only system-repo.ts may import this module, and only this module may read the secret key.
 * eslint.config.mjs enforces both rules.
 */
export function systemDb(env: Cloudflare.Env): Db {
  const { url } = supabaseSettings(env);
  // Typed as a string, but an unset secret is undefined at runtime.
  const secretKey: string | undefined = env.SUPABASE_SECRET_KEY;
  if (!secretKey) throw new Error('Missing setting: SUPABASE_SECRET_KEY must be set');
  // The gateway maps the secret key to the service role; it is never sent as a bearer token.
  return postgrest(url, { apikey: secretKey });
}
