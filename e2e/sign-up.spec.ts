import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { MeResponseSchema } from '@nexus/shared';
import { deleteTestUser, localSupabase, type Session, type TestUser } from './support/supabase';

/**
 * Sign-up, through Supabase Auth itself. It has been open to everyone since 2026-12-25 (the
 * owner's decision): the before-user-created hook that made it invite-only
 * (supabase/migrations/20261216060000_invite_only_signup.sql) is off in supabase/config.jsonc
 * and in the hosted project. The local stack keeps email sign-up on so this can be tested
 * without a provider; the hosted project has it off, and GitHub and Google sign-ups go the same
 * way. The invite list stays, for closing sign-up again (RUNBOOK §4).
 */
async function auth(pathname: string, body: unknown): Promise<Response> {
  const { url, publishableKey } = localSupabase();
  return fetch(`${url}/auth/v1${pathname}`, {
    method: 'POST',
    headers: { apikey: publishableKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const address = (label: string) => `e2e-signup-${label}-${randomUUID()}@example.test`;
const password = () => randomBytes(24).toString('base64url');

test.describe('sign-up', () => {
  test('an address nobody invited signs up and can use NEXUS', async ({ request }) => {
    const email = address('newcomer');
    const secret = password();
    const signUp = await auth('/signup', { email, password: secret });
    expect(signUp.status).toBe(200);
    const session = (await signUp.json()) as Session;
    const user: TestUser = {
      id: session.user.id,
      email,
      password: secret,
      session,
      bearer: `Bearer ${session.access_token}`,
    };
    try {
      const me = await request.get('/api/v1/me', { headers: { authorization: user.bearer } });
      expect(me.status()).toBe(200);
      // A new account still has to confirm its age, accept the Terms and pass Turnstile.
      expect(MeResponseSchema.parse(await me.json()).onboarded).toBe(false);
    } finally {
      await deleteTestUser(user);
    }
  });

  test('the invite list, kept for closing sign-up again, can’t be changed with the public key', async () => {
    const { url, publishableKey } = localSupabase();
    const response = await fetch(`${url}/rest/v1/rpc/invite_signup`, {
      method: 'POST',
      headers: { apikey: publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ p_email: address('self') }),
    });
    expect(response.status).toBe(401);
  });
});
