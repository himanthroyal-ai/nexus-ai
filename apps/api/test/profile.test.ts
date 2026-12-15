import { ErrorEnvelopeSchema, ProfileSchema } from '@nexus/shared';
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
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const PROFILE = 'https://nexus.example/api/v1/me/profile';

const PROFILE_ROW = {
  id: USER_ID,
  display_name: 'Ada',
  avatar_url: null,
  timezone: 'Asia/Kolkata',
};

function patchProfile(body: unknown) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    PROFILE,
    {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    env,
  );
}

/** PostgREST stand-in: answers the profile update with the row it would return. */
function fakeProfiles(row: Record<string, unknown> = PROFILE_ROW) {
  return interceptFetch((request) => {
    if (request.url.pathname === '/rest/v1/profiles') return json(row);
    return unexpected(request);
  });
}

describe('PATCH /api/v1/me/profile', () => {
  it('saves the name and time zone with the user’s own token, on their own row', async () => {
    const requests = fakeProfiles({ ...PROFILE_ROW, display_name: 'Ada L.' });
    const response = await patchProfile({ displayName: '  Ada L.  ', timezone: 'Asia/Kolkata' });

    expect(response.status).toBe(200);
    expect(ProfileSchema.parse(await response.json())).toEqual({
      id: USER_ID,
      displayName: 'Ada L.',
      avatarUrl: null,
      timezone: 'Asia/Kolkata',
    });
    expect(requests).toHaveLength(1);
    const [update] = requests;
    expect(update?.method).toBe('PATCH');
    expect(update?.url.searchParams.get('id')).toBe(`eq.${USER_ID}`);
    expect(update?.headers.get('authorization')).toBe(`Bearer ${token}`);
    // Trimmed, and nothing but the two columns users may change.
    expect(JSON.parse(update?.body ?? '')).toEqual({
      display_name: 'Ada L.',
      timezone: 'Asia/Kolkata',
    });
  });

  it('changes only the fields sent', async () => {
    const requests = fakeProfiles();
    expect((await patchProfile({ timezone: 'Europe/Paris' })).status).toBe(200);
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({ timezone: 'Europe/Paris' });
  });

  it('clears the name when it is blank or null', async () => {
    const requests = fakeProfiles({ ...PROFILE_ROW, display_name: null });
    for (const displayName of ['   ', null]) {
      const response = await patchProfile({ displayName });
      expect(response.status).toBe(200);
      expect(ProfileSchema.parse(await response.json()).displayName).toBeNull();
    }
    expect(requests.map((request) => JSON.parse(request.body) as unknown)).toEqual([
      { display_name: null },
      { display_name: null },
    ]);
  });

  it('answers 404 when the profile row is gone (a deleted account)', async () => {
    interceptFetch(() =>
      json(
        { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
        { status: 406 },
      ),
    );
    const response = await patchProfile({ timezone: 'UTC' });
    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('not_found');
  });

  const refused: [string, unknown][] = [
    ['with nothing to change', {}],
    ['with a column users may not change', { termsVersion: '2026-12-11' }],
    ['with an avatar address (not editable here)', { avatarUrl: 'https://example.com/a.png' }],
    ['with a name over 80 characters', { displayName: 'x'.repeat(81) }],
    ['with a time zone that is not an IANA name', { timezone: 'not a zone; drop table' }],
    ['with a user id', { id: '00000000-0000-4000-8000-000000000000' }],
  ];
  for (const [name, body] of refused) {
    it(`rejects a request ${name}, before touching the database`, async () => {
      const requests = interceptFetch(unexpected);
      const response = await patchProfile(body);
      expect(response.status).toBe(400);
      expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('bad_request');
      expect(requests).toHaveLength(0);
    });
  }

  it('refuses a request without a token', async () => {
    const requests = interceptFetch(unexpected);
    const response = await createApp({ auth: { keySet: () => keys.keySet } }).request(
      PROFILE,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ timezone: 'UTC' }),
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(requests).toHaveLength(0);
  });
});
