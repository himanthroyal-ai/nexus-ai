import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { MeResponseSchema } from '@nexus/shared';
import { deleteTestUser, localSupabase, type Session, type TestUser } from './support/supabase';

/**
 * Invite-only sign-up (Phase 11, task 1), through Supabase Auth itself: its before-user-created
 * hook runs supabase/migrations/20261216060000_invite_only_signup.sql. The local stack keeps
 * email sign-up on so this can be tested without a provider; the hosted project has it off,
 * and GitHub and Google sign-ups meet the same hook.
 */
const REFUSAL = 'NEXUS AI is invite-only for now. Ask its owner for an invite.';

async function auth(pathname: string, body: unknown): Promise<Response> {
  const { url, publishableKey } = localSupabase();
  return fetch(`${url}/auth/v1${pathname}`, {
    method: 'POST',
    headers: { apikey: publishableKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function invite(email: string): Promise<Response> {
  const { url, secretKey } = localSupabase();
  return fetch(`${url}/rest/v1/rpc/invite_signup`, {
    method: 'POST',
    headers: { apikey: secretKey, 'content-type': 'application/json' },
    body: JSON.stringify({ p_email: email }),
  });
}

const address = (label: string) => `e2e-invite-${label}-${randomUUID()}@example.test`;
const password = () => randomBytes(24).toString('base64url');

test.describe('invite-only sign-up', () => {
  test('an address that wasn’t invited gets no account, by password or by email code', async () => {
    const signUp = await auth('/signup', { email: address('stranger'), password: password() });
    expect(signUp.status).toBe(403);
    expect(((await signUp.json()) as { msg?: string }).msg).toBe(REFUSAL);

    const code = await auth('/otp', { email: address('stranger'), create_user: true });
    expect(code.status).toBe(403);
    expect(((await code.json()) as { msg?: string }).msg).toBe(REFUSAL);
  });

  test('an invited address signs up, however it is written, and can use NEXUS', async ({
    request,
  }) => {
    const email = address('friend');
    const invited = await invite(`  ${email.toUpperCase()} `);
    expect(invited.status).toBe(200);
    expect(await invited.json()).toBe(email);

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
      expect(MeResponseSchema.parse(await me.json()).onboarded).toBe(false);
    } finally {
      await deleteTestUser(user);
    }
  });

  test('the invite list can’t be changed or read with the public key', async () => {
    const { url, publishableKey } = localSupabase();
    const response = await fetch(`${url}/rest/v1/rpc/invite_signup`, {
      method: 'POST',
      headers: { apikey: publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ p_email: address('self') }),
    });
    expect(response.status).toBe(401);
  });
});
