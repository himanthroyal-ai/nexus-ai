import { ErrorEnvelopeSchema, MeResponseSchema, TERMS_VERSION } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import {
  createTestKeys,
  interceptFetch,
  json,
  signToken,
  unexpected,
  USER_ID,
  type RecordedRequest,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ONBOARDING = 'https://nexus.example/api/v1/me/onboarding';

const VALID_BODY = {
  turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
  confirmAdult: true,
  termsVersion: TERMS_VERSION,
  allowTrainingProviders: false,
  displayName: 'Ada',
  timezone: 'Asia/Kolkata',
};

const TEST_KEY_PASS = {
  success: true,
  hostname: 'example.com',
  'error-codes': [],
  metadata: { result_with_testing_key: true },
};
const REAL_KEY_PASS = {
  success: true,
  hostname: 'nexus.example',
  action: 'onboarding',
  'error-codes': [],
};

const PROFILE_ROW = {
  id: USER_ID,
  display_name: 'Ada',
  avatar_url: null,
  timezone: 'Asia/Kolkata',
  onboarded_at: '2026-12-11T10:00:00+00:00',
  age_confirmed_at: '2026-12-11T10:00:00+00:00',
  terms_accepted_at: '2026-12-11T10:00:00+00:00',
  terms_version: TERMS_VERSION,
  created_at: '2026-12-11T09:00:00+00:00',
  updated_at: '2026-12-11T10:00:00+00:00',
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

/** Cloudflare and PostgREST stand-ins; `siteverify` is what Cloudflare answers. */
function fakeServices(siteverify: unknown) {
  return interceptFetch((request) => {
    if (request.url.href === SITEVERIFY) return json(siteverify);
    if (request.url.pathname === '/rest/v1/user_preferences') return json(PREFERENCE_ROW);
    if (request.url.pathname === '/rest/v1/rpc/complete_onboarding') return json(PROFILE_ROW);
    return unexpected(request);
  });
}

function onboard(body: unknown, environment = 'test') {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    ONBOARDING,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    { ...env, ENVIRONMENT: environment },
  );
}

const find = (requests: RecordedRequest[], path: string) =>
  requests.find((request) => request.url.pathname === path || request.url.href === path);

describe('POST /api/v1/me/onboarding', () => {
  it('verifies Turnstile, saves the consent as the user, then records onboarding as the server', async () => {
    const requests = fakeServices(TEST_KEY_PASS);

    const response = await onboard(VALID_BODY);

    expect(response.status).toBe(200);
    expect(MeResponseSchema.parse(await response.json()).onboarded).toBe(true);
    expect(requests.map((r) => r.url.pathname)).toEqual([
      '/turnstile/v0/siteverify',
      '/rest/v1/user_preferences',
      '/rest/v1/rpc/complete_onboarding',
    ]);

    // The secret stays server-side; no IP is sent when the request did not carry one.
    const siteverify = find(requests, SITEVERIFY);
    expect(JSON.parse(siteverify?.body ?? '')).toEqual({
      secret: 'turnstile-secret-test',
      response: VALID_BODY.turnstileToken,
    });

    // The consent choice is the user's own data: written with their token, under RLS.
    const consent = find(requests, '/rest/v1/user_preferences');
    expect(consent?.method).toBe('PATCH');
    expect(consent?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(JSON.parse(consent?.body ?? '')).toEqual({ allow_training_providers: false });

    // 18+ and terms are server-only: the secret key, no user token, and the owner id from
    // the verified token rather than the request.
    const record = find(requests, '/rest/v1/rpc/complete_onboarding');
    expect(record?.headers.get('apikey')).toBe('sb_secret_test');
    expect(record?.headers.get('authorization')).toBeNull();
    expect(JSON.parse(record?.body ?? '')).toEqual({
      p_owner_id: USER_ID,
      p_terms_version: TERMS_VERSION,
      p_display_name: 'Ada',
      p_timezone: 'Asia/Kolkata',
    });
  });

  it('saves the memory choice with the consent, when one is made', async () => {
    const requests = fakeServices(TEST_KEY_PASS);

    const response = await onboard({ ...VALID_BODY, memoryEnabled: false });

    expect(response.status).toBe(200);
    const choice = find(requests, '/rest/v1/user_preferences');
    expect(JSON.parse(choice?.body ?? '')).toEqual({
      allow_training_providers: false,
      memory_enabled: false,
    });
  });

  it('accepts a real-key result only for this action and hostname', async () => {
    fakeServices(REAL_KEY_PASS);
    expect((await onboard(VALID_BODY, 'production')).status).toBe(200);

    for (const result of [
      { ...REAL_KEY_PASS, action: 'login' },
      { ...REAL_KEY_PASS, hostname: 'evil.example' },
    ]) {
      fakeServices(result);
      expect((await onboard(VALID_BODY, 'production')).status).toBe(403);
    }
  });

  it('refuses test-key results in production, before touching the database', async () => {
    const requests = fakeServices(TEST_KEY_PASS);

    const response = await onboard(VALID_BODY, 'production');

    expect(response.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('forbidden');
    expect(requests.map((r) => r.url.pathname)).toEqual(['/turnstile/v0/siteverify']);
  });

  it('refuses a failed or reused Turnstile token', async () => {
    const requests = fakeServices({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    expect((await onboard(VALID_BODY)).status).toBe(403);
    expect(requests).toHaveLength(1);
  });

  it('answers 503 when Turnstile cannot be reached', async () => {
    interceptFetch(() => Promise.reject(new TypeError('fetch failed')));
    const response = await onboard(VALID_BODY);
    expect(response.status).toBe(503);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.retryable).toBe(true);
  });

  const invalidBodies: [string, Record<string, unknown>][] = [
    ['without the 18+ confirmation', { ...VALID_BODY, confirmAdult: false }],
    ['accepting outdated terms', { ...VALID_BODY, termsVersion: '2020-01-01' }],
    ['without a consent choice', { ...VALID_BODY, allowTrainingProviders: undefined }],
    ['without a Turnstile token', { ...VALID_BODY, turnstileToken: '' }],
    ['naming another owner', { ...VALID_BODY, ownerId: '22222222-2222-4222-8222-222222222222' }],
    ['with a malformed time zone', { ...VALID_BODY, timezone: 'Not a zone!' }],
  ];

  for (const [name, body] of invalidBodies) {
    it(`rejects a request ${name}, before any outside call`, async () => {
      const requests = interceptFetch(unexpected);
      const response = await onboard(body);
      expect(response.status).toBe(400);
      expect(requests).toHaveLength(0);
    });
  }
});
