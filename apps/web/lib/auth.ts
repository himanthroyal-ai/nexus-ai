import { GoTrueClient } from '@supabase/auth-js';
import { z } from 'zod';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';

/** localStorage key of the session. The PKCE code verifier is stored next to it. */
export const AUTH_STORAGE_KEY = 'nexus-auth';
/** sessionStorage key of the page to return to after signing in. */
const RETURN_TO_KEY = 'nexus-return-to';

let client: GoTrueClient | undefined;

/** Session fields that hold the sign-in provider's own tokens (GitHub's or Google's). */
const PROVIDER_TOKEN_FIELDS = new Set(['provider_token', 'provider_refresh_token']);

/**
 * A stored session without the sign-in provider's own tokens. Supabase passes them on once,
 * right after sign-in; NEXUS never calls GitHub or Google for the user, so keeping them would
 * only give an injected script one more credential to steal. Anything else is left as it is.
 */
export function withoutProviderTokens(json: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return json;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return json;
  const entries = Object.entries(parsed);
  if (!entries.some(([field]) => PROVIDER_TOKEN_FIELDS.has(field))) return json;
  return JSON.stringify(
    Object.fromEntries(entries.filter(([field]) => !PROVIDER_TOKEN_FIELDS.has(field))),
  );
}

/** localStorage, except that the session is saved without the provider's tokens. */
const authStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => {
    window.localStorage.setItem(
      key,
      key === AUTH_STORAGE_KEY ? withoutProviderTokens(value) : value,
    );
  },
  removeItem: (key: string) => {
    window.localStorage.removeItem(key);
  },
};

/**
 * The browser's Supabase Auth client. Sign-in uses PKCE; the session lives in localStorage
 * and is refreshed before it expires. Created on first use, so prerendering never runs it.
 */
export function authClient(): GoTrueClient {
  client ??= new GoTrueClient({
    url: `${SUPABASE_URL}/auth/v1`,
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
    storageKey: AUTH_STORAGE_KEY,
    storage: authStorage,
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    // The callback page exchanges the code itself, exactly once.
    detectSessionInUrl: false,
  });
  return client;
}

const PLACEHOLDER_ORIGIN = 'https://nexus.invalid';

/**
 * A path on this site to go to after signing in, or '/' for anything else, so a crafted link
 * can't send someone to another site. The sign-in pages themselves also become '/'.
 */
export function safeReturnPath(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  let url: URL;
  try {
    url = new URL(value, PLACEHOLDER_ORIGIN);
  } catch {
    return '/';
  }
  // The URL parser drops tabs and newlines, so "/\t/evil.example" ends up on another origin.
  if (url.origin !== PLACEHOLDER_ORIGIN) return '/';
  if (url.pathname.startsWith('/auth/') || /^\/(sign-in|onboarding)\/?$/.test(url.pathname)) {
    return '/';
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function rememberReturnPath(path: string): void {
  sessionStorage.setItem(RETURN_TO_KEY, safeReturnPath(path));
}

const ACCOUNT_DELETED_KEY = 'nexus-account-deleted';

/** Remembers, for this tab's sign-in page, that the account was just deleted. */
export function noteAccountDeleted(): void {
  sessionStorage.setItem(ACCOUNT_DELETED_KEY, '1');
}

/** Whether the account was just deleted in this tab. */
export function accountJustDeleted(): boolean {
  return (
    typeof sessionStorage !== 'undefined' && sessionStorage.getItem(ACCOUNT_DELETED_KEY) === '1'
  );
}

/** Forgets that note, once the sign-in page has shown it. */
export function forgetAccountDeleted(): void {
  sessionStorage.removeItem(ACCOUNT_DELETED_KEY);
}

/** The page remembered before signing in (once), or '/'. */
export function takeReturnPath(): string {
  const path = sessionStorage.getItem(RETURN_TO_KEY);
  sessionStorage.removeItem(RETURN_TO_KEY);
  return safeReturnPath(path);
}

export const OAUTH_PROVIDERS = [
  { id: 'github', label: 'GitHub' },
  { id: 'google', label: 'Google' },
] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDERS)[number]['id'];

const AuthSettingsSchema = z.object({ external: z.record(z.string(), z.unknown()) });

/** The sign-in providers the auth server has switched on, in display order. */
export async function enabledProviders(signal?: AbortSignal): Promise<OAuthProviderId[]> {
  const timeout = AbortSignal.timeout(8_000);
  const response = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`Auth settings answered ${String(response.status)}`);
  const { external } = AuthSettingsSchema.parse(await response.json());
  return OAUTH_PROVIDERS.map((provider) => provider.id).filter((id) => external[id] === true);
}

/** Leaves for the provider's consent page; the callback page finishes the sign-in. */
export async function signInWith(provider: OAuthProviderId, returnTo: string): Promise<void> {
  rememberReturnPath(returnTo);
  const { error } = await authClient().signInWithOAuth({
    provider,
    options: { redirectTo: `${window.location.origin}/auth/callback` },
  });
  if (error) throw error;
}
