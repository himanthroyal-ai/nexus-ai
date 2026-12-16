/**
 * Supabase settings for this deployment (apps/api/.dev.vars.example lists them). A missing
 * value is our misconfiguration, so it surfaces as a logged 500, never as the caller's fault.
 */
export interface SupabaseSettings {
  /** Project URL without a trailing slash, e.g. https://<ref>.supabase.co */
  readonly url: string;
  readonly publishableKey: string;
  /** The `iss` claim of this project's access tokens. */
  readonly issuer: string;
}

export function supabaseSettings(env: Cloudflare.Env): SupabaseSettings {
  // Empty in .dev.vars.example, and undefined at runtime when not set at all.
  const { SUPABASE_URL: rawUrl, SUPABASE_PUBLISHABLE_KEY: publishableKey } = env;
  if (!rawUrl || !publishableKey) {
    throw new Error('Missing setting: SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be set');
  }
  const url = rawUrl.replace(/\/+$/, '');
  if (env.ENVIRONMENT === 'production' && !isDeployableSupabaseUrl(url)) {
    throw new Error('Wrong setting: SUPABASE_URL must be a hosted project in production');
  }
  return { url, publishableKey, issuer: `${url}/auth/v1` };
}

/**
 * Whether a deployed Worker may use this Supabase address (Phase 11): `https` on its usual port,
 * and a name, never `localhost` or an IP address. The local stack's address
 * (`http://127.0.0.1:54321`) can't reach production by mistake.
 */
export function isDeployableSupabaseUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname;
  return (
    parsed.protocol === 'https:' &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === '' &&
    host.includes('.') &&
    !host.startsWith('[') &&
    !/^[\d.]+$/.test(host) &&
    host !== 'localhost' &&
    !host.endsWith('.localhost')
  );
}
