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
  return { url, publishableKey, issuer: `${url}/auth/v1` };
}
