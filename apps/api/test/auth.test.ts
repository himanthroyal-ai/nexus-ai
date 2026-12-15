import { ErrorEnvelopeSchema, MeResponseSchema } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import {
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  UnsecuredJWT,
  type JWTHeaderParameters,
  type JWTVerifyGetKey,
} from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  USER_ID,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
beforeAll(async () => {
  keys = await createTestKeys();
});

const ME = 'https://nexus.example/api/v1/me';

function app(keySet?: JWTVerifyGetKey) {
  return createApp({ auth: { keySet: () => keySet ?? keys.keySet } });
}

function getMe(token: string | undefined, keySet?: JWTVerifyGetKey) {
  const headers: Record<string, string> = token === undefined ? {} : { authorization: token };
  return app(keySet).request(ME, { headers }, env);
}

const PROFILE_ROW = {
  id: USER_ID,
  display_name: 'Ada',
  avatar_url: null,
  timezone: 'Asia/Kolkata',
  age_confirmed_at: '2026-12-11T10:00:00.123456+00:00',
  terms_accepted_at: '2026-12-11T10:00:00.123456+00:00',
  terms_version: '2026-12-11',
};
const PREFERENCE_ROW = {
  custom_instructions: '',
  response_style: 'balanced',
  preferred_language: 'und',
  default_model: 'auto',
  memory_enabled: true,
  memory_auto_extract: true,
  web_search_default: false,
  allow_training_providers: false,
  theme: 'system',
};

/** Answers the two reads of GET /me like PostgREST would. */
function fakeProfileReads() {
  return interceptFetch((request) => {
    if (request.url.pathname === '/rest/v1/profiles') return json(PROFILE_ROW);
    if (request.url.pathname === '/rest/v1/user_preferences') return json(PREFERENCE_ROW);
    return unexpected(request);
  });
}

async function expectRejected(response: Response, challenge: string, message: RegExp) {
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toBe(challenge);
  const body = ErrorEnvelopeSchema.parse(await response.json());
  expect(body.error.code).toBe('unauthorized');
  expect(body.error.message).toMatch(message);
}

describe('requireUser: valid tokens', () => {
  it('lets a valid token through and queries the database with that same token', async () => {
    const requests = fakeProfileReads();
    const token = await signToken(keys);

    const response = await getMe(`Bearer ${token}`);

    expect(response.status).toBe(200);
    const me = MeResponseSchema.parse(await response.json());
    expect(me.profile.id).toBe(USER_ID);
    expect(me.onboarded).toBe(true);
    expect(me.isAdmin).toBe(false);

    // Row Level Security sees the caller: the user's token, and never the secret key.
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.url.origin).toBe(PROJECT_URL);
      expect(request.headers.get('authorization')).toBe(`Bearer ${token}`);
      expect(request.headers.get('apikey')).toBe('sb_publishable_test');
    }
    expect(
      requests.map((r) => r.url.searchParams.get('id') ?? r.url.searchParams.get('user_id')),
    ).toEqual([`eq.${USER_ID}`, `eq.${USER_ID}`]);
  });

  it('marks admins from app_metadata only', async () => {
    fakeProfileReads();
    const admin = await signToken(keys, { claims: { app_metadata: { role: 'admin' } } });
    expect(MeResponseSchema.parse(await (await getMe(`Bearer ${admin}`)).json()).isAdmin).toBe(
      true,
    );

    // user_metadata is editable by the user through the Auth API, so it grants nothing.
    const pretender = await signToken(keys, { claims: { user_metadata: { role: 'admin' } } });
    expect(MeResponseSchema.parse(await (await getMe(`Bearer ${pretender}`)).json()).isAdmin).toBe(
      false,
    );
  });

  it('reports onboarding as incomplete until the current terms are accepted', async () => {
    interceptFetch((request) =>
      request.url.pathname === '/rest/v1/profiles'
        ? json({ ...PROFILE_ROW, terms_version: '2025-01-01' })
        : json(PREFERENCE_ROW),
    );
    const response = await getMe(`Bearer ${await signToken(keys)}`);
    expect(MeResponseSchema.parse(await response.json()).onboarded).toBe(false);
  });

  it('treats a valid token of a deleted account as signed out', async () => {
    interceptFetch(() => new Response('null', { headers: { 'content-type': 'application/json' } }));
    const response = await getMe(`Bearer ${await signToken(keys)}`);
    expect(response.status).toBe(401);
  });
});

describe('requireUser: refused tokens', () => {
  it('refuses a request without a token, naming the scheme', async () => {
    await expectRejected(await getMe(undefined), 'Bearer', /sign in/i);
  });

  it('refuses malformed authorization headers', async () => {
    const token = await signToken(keys);
    for (const header of [`Basic ${token}`, `bearer ${token}`, 'Bearer abc', `Bearer ${token} x`]) {
      await expectRejected(await getMe(header), 'Bearer', /sign in/i);
    }
  });

  it('refuses an unsigned token (alg: none)', async () => {
    const unsigned = new UnsecuredJWT({ role: 'authenticated' })
      .setSubject(USER_ID)
      .setIssuer(`${PROJECT_URL}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .encode();
    await expectRejected(await getMe(`Bearer ${unsigned}`), 'Bearer', /sign in/i);
  });

  it('says so when the token has expired', async () => {
    const expired = await signToken(keys, { expiresAt: Math.floor(Date.now() / 1000) - 60 });
    await expectRejected(
      await getMe(`Bearer ${expired}`),
      'Bearer error="invalid_token"',
      /expired/i,
    );
  });

  /** A token signed by a key of the sender's own, whose header says where to find it. */
  async function selfKeyedToken(
    header: (publicKey: Record<string, unknown>) => Partial<JWTHeaderParameters>,
  ): Promise<string> {
    const own = await generateKeyPair('ES256', { extractable: true });
    const publicKey = { ...(await exportJWK(own.publicKey)) };
    return new SignJWT({ role: 'authenticated', aal: 'aal1', mfa_enrolled: false })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key', ...header(publicKey) })
      .setSubject(USER_ID)
      .setIssuer(`${PROJECT_URL}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(own.privateKey);
  }

  const refused: [string, () => Promise<string>][] = [
    ['signed by an untrusted key', () => signToken(keys, { key: keys.strangerKey })],
    ['naming an unknown key id', () => signToken(keys, { kid: 'other-key' })],
    [
      'that is not valid yet (nbf an hour from now)',
      () => signToken(keys, { claims: { nbf: Math.floor(Date.now() / 1000) + 3600 } }),
    ],
    ['carrying its own key in its header (jwk)', () => selfKeyedToken((jwk) => ({ jwk }))],
    [
      'naming its own key set (jku), which is never fetched',
      () => selfKeyedToken(() => ({ jku: 'https://keys.example.test/jwks.json' })),
    ],
    [
      'naming its own certificate (x5u), which is never fetched',
      () => selfKeyedToken(() => ({ x5u: 'https://keys.example.test/cert.pem' })),
    ],
    ['from another issuer', () => signToken(keys, { issuer: 'https://evil.supabase.co/auth/v1' })],
    ['for another audience', () => signToken(keys, { audience: 'service' })],
    ['with the anon role', () => signToken(keys, { claims: { role: 'anon' } })],
    ['with the service_role role', () => signToken(keys, { claims: { role: 'service_role' } })],
    ['of an anonymous user', () => signToken(keys, { claims: { is_anonymous: true } })],
    ['whose subject is not a user id', () => signToken(keys, { sub: 'admin' })],
    [
      'signed with HS256 (algorithm confusion)',
      () =>
        new SignJWT({ role: 'authenticated' })
          .setProtectedHeader({ alg: 'HS256', kid: 'test-key' })
          .setSubject(USER_ID)
          .setIssuer(`${PROJECT_URL}/auth/v1`)
          .setAudience('authenticated')
          .setExpirationTime('1h')
          .sign(new TextEncoder().encode('a-guessable-shared-secret')),
    ],
  ];

  for (const [name, makeToken] of refused) {
    it(`refuses a token ${name}`, async () => {
      const requests = interceptFetch(unexpected);
      await expectRejected(
        await getMe(`Bearer ${await makeToken()}`),
        'Bearer error="invalid_token"',
        /sign in/i,
      );
      expect(requests, 'no database call for a refused token').toHaveLength(0);
    });
  }
});

describe('requireUser: two-factor sign-in', () => {
  async function expectSecondFactorRequired(token: string) {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    const response = await getMe(`Bearer ${token}`);

    expect(response.status).toBe(403);
    // Not a refused token: the client asks for the code instead of signing out.
    expect(response.headers.get('www-authenticate')).toBeNull();
    const body = ErrorEnvelopeSchema.parse(await response.json());
    expect(body.error).toMatchObject({ code: 'second_factor_required', retryable: false });
    expect(body.error.message).toMatch(/authenticator app/);
    expect(requests, 'nothing runs before the second factor').toHaveLength(0);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'auth_rejected', reason: 'second_factor' }),
    );
  }

  it('refuses a first-step token of an account with an authenticator app', async () => {
    await expectSecondFactorRequired(
      await signToken(keys, { claims: { mfa_enrolled: true, aal: 'aal1' } }),
    );
  });

  it('refuses one that names no assurance level', async () => {
    await expectSecondFactorRequired(
      await signToken(keys, { claims: { mfa_enrolled: true, aal: undefined } }),
    );
  });

  it('lets the token through once the code has been entered (aal2)', async () => {
    fakeProfileReads();
    const token = await signToken(keys, { claims: { mfa_enrolled: true, aal: 'aal2' } });
    expect((await getMe(`Bearer ${token}`)).status).toBe(200);
  });

  it('lets a first-step token through for an account without one', async () => {
    fakeProfileReads();
    const token = await signToken(keys, { claims: { mfa_enrolled: false, aal: 'aal1' } });
    expect((await getMe(`Bearer ${token}`)).status).toBe(200);
  });

  for (const [name, value] of [
    ['missing', undefined],
    ['a string', 'false'],
    ['null', null],
  ] as const) {
    it(`refuses every token, with a 503, when our Auth hook's claim is ${name}`, async () => {
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const requests = interceptFetch(unexpected);
      const token = await signToken(keys, { claims: { mfa_enrolled: value } });

      const response = await getMe(`Bearer ${token}`);

      expect(response.status).toBe(503);
      const body = ErrorEnvelopeSchema.parse(await response.json());
      expect(body.error.code).toBe('provider_unavailable');
      expect(requests).toHaveLength(0);
      expect(errorLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'auth_hook_missing' }),
      );
    });
  }

  it('checks the signature before the hook claim', async () => {
    const forged = await signToken(keys, {
      key: keys.strangerKey,
      claims: { mfa_enrolled: undefined },
    });
    await expectRejected(
      await getMe(`Bearer ${forged}`),
      'Bearer error="invalid_token"',
      /sign in/i,
    );
  });
});

describe('requireUser: key set outages', () => {
  const outages: [string, Error][] = [
    ['times out', new errors.JWKSTimeout()],
    ['is unreachable', new TypeError('fetch failed')],
  ];

  for (const [name, failure] of outages) {
    it(`answers 503, not 401, when the key set ${name}`, async () => {
      const failing: JWTVerifyGetKey = () => Promise.reject(failure);
      const response = await getMe(`Bearer ${await signToken(keys)}`, failing);

      expect(response.status).toBe(503);
      const body = ErrorEnvelopeSchema.parse(await response.json());
      expect(body.error).toMatchObject({ code: 'provider_unavailable', retryable: true });
    });
  }
});
