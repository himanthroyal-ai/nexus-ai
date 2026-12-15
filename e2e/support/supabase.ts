import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The local Supabase stack, as the Worker under test sees it: settings come from
 * apps/api/.dev.vars, which `pnpm dev:env` writes. Test users are created through the Auth
 * admin API with the local secret key, and deleted again after each test.
 */
interface LocalSupabase {
  url: string;
  publishableKey: string;
  secretKey: string;
}

let cached: LocalSupabase | undefined;

export function localSupabase(): LocalSupabase {
  if (cached) return cached;
  let text: string;
  try {
    text = readFileSync(path.resolve(import.meta.dirname, '../../apps/api/.dev.vars'), 'utf8');
  } catch {
    throw new Error('apps/api/.dev.vars is missing. Run `pnpm db:start` and `pnpm dev:env` first.');
  }
  const vars = new Map(
    text
      .split(/\r?\n/)
      .map((line) => /^([A-Z_]+)=(.*)$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]] as const),
  );
  const url = vars.get('SUPABASE_URL');
  const publishableKey = vars.get('SUPABASE_PUBLISHABLE_KEY');
  const secretKey = vars.get('SUPABASE_SECRET_KEY');
  if (!url || !publishableKey || !secretKey) {
    throw new Error('apps/api/.dev.vars is incomplete. Run `pnpm dev:env` again.');
  }
  cached = { url, publishableKey, secretKey };
  return cached;
}

export interface Session {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number;
  token_type: string;
  user: { id: string; email: string };
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  session: Session;
  /** Authorization header value for API calls. */
  bearer: string;
}

async function authRequest(pathname: string, init: RequestInit, key: string): Promise<Response> {
  const { url } = localSupabase();
  return fetch(`${url}/auth/v1${pathname}`, {
    ...init,
    headers: { apikey: key, 'content-type': 'application/json' },
  });
}

/** Creates a confirmed user with a random password and signs them in. */
export async function createTestUser(
  label: string,
  { admin = false }: { admin?: boolean } = {},
): Promise<TestUser> {
  const { secretKey, publishableKey } = localSupabase();
  const email = `e2e-${label}-${randomUUID()}@example.test`;
  const password = randomBytes(24).toString('base64url');

  const created = await authRequest(
    '/admin/users',
    {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: `Test ${label}` },
        // Only the service key can set app_metadata: what makes an administrator.
        ...(admin ? { app_metadata: { role: 'admin' } } : {}),
      }),
    },
    secretKey,
  );
  if (!created.ok) throw new Error(`Could not create a test user: ${String(created.status)}`);
  const { id } = (await created.json()) as { id: string };

  const signedIn = await authRequest(
    '/token?grant_type=password',
    { method: 'POST', body: JSON.stringify({ email, password }) },
    publishableKey,
  );
  if (!signedIn.ok) throw new Error(`Could not sign in a test user: ${String(signedIn.status)}`);
  const session = (await signedIn.json()) as Session;
  return { id, email, password, session, bearer: `Bearer ${session.access_token}` };
}

/**
 * The same user signed in once more, as on another device: a new session, and a token from
 * the first step of the sign-in (the second factor, if any, is still to come).
 */
export async function signInAgain(user: TestUser): Promise<TestUser> {
  const response = await authRequest(
    '/token?grant_type=password',
    { method: 'POST', body: JSON.stringify({ email: user.email, password: user.password }) },
    localSupabase().publishableKey,
  );
  if (!response.ok) throw new Error(`Could not sign in again: ${String(response.status)}`);
  const session = (await response.json()) as Session;
  return { ...user, session, bearer: `Bearer ${session.access_token}` };
}

export async function deleteTestUser(user: TestUser): Promise<void> {
  const remove = () =>
    authRequest(`/admin/users/${user.id}`, { method: 'DELETE' }, localSupabase().secretKey);
  let response = await remove();
  // A test can end while its last answer is still being saved, and deleting the user then can
  // deadlock with it; the second try goes through (as the API's account deletion does).
  if (response.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    response = await remove();
  }
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not delete a test user: ${String(response.status)}`);
  }
}

/** Bans the user in Supabase Auth, as the operator would in the dashboard. */
export async function banTestUser(user: TestUser, duration = '24h'): Promise<void> {
  const response = await authRequest(
    `/admin/users/${user.id}`,
    { method: 'PUT', body: JSON.stringify({ ban_duration: duration }) },
    localSupabase().secretKey,
  );
  if (!response.ok) throw new Error(`Could not ban a test user: ${String(response.status)}`);
}

/** Whether Auth still has the user (an account deleted from Settings has none). */
export async function userExists(user: TestUser): Promise<boolean> {
  const response = await authRequest(`/admin/users/${user.id}`, {}, localSupabase().secretKey);
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`Could not look up a test user: ${String(response.status)}`);
  return true;
}

/**
 * Marks the user as onboarded straight in the database (the server-only function the API's
 * onboarding endpoint calls), for tests about everything after onboarding.
 */
export async function completeOnboarding(user: TestUser, termsVersion: string): Promise<void> {
  const { url, secretKey } = localSupabase();
  const response = await fetch(`${url}/rest/v1/rpc/complete_onboarding`, {
    method: 'POST',
    headers: { apikey: secretKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      p_owner_id: user.id,
      p_terms_version: termsVersion,
      p_display_name: null,
      p_timezone: 'UTC',
    }),
  });
  if (!response.ok) throw new Error(`Could not onboard a test user: ${String(response.status)}`);
}

/** Asks Supabase Auth for a new session with this refresh token; true if it still works. */
export async function refreshTokenWorks(refreshToken: string): Promise<boolean> {
  const response = await authRequest(
    '/token?grant_type=refresh_token',
    { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) },
    localSupabase().publishableKey,
  );
  return response.ok;
}

/** A Data API call made directly with the user's token, as a malicious client could. */
export async function asUser(user: TestUser, pathname: string, init: RequestInit = {}) {
  const { url, publishableKey } = localSupabase();
  return fetch(`${url}/rest/v1${pathname}`, {
    ...init,
    headers: {
      apikey: publishableKey,
      authorization: user.bearer,
      'content-type': 'application/json',
      prefer: 'return=representation',
    },
  });
}
