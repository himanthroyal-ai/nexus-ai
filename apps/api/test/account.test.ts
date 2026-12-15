import { ErrorEnvelopeSchema } from '@nexus/shared';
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

const BASE = 'https://nexus.example/api/v1/me';
const SUPABASE = 'https://project.supabase.test';
const EXPORT_RPC = `${SUPABASE}/rest/v1/rpc/export_my_data`;
const ADMIN_USER = `${SUPABASE}/auth/v1/admin/users/${USER_ID}`;
const DELETED_RPC = `${SUPABASE}/rest/v1/rpc/account_deleted`;
const SESSION_OK_RPC = `${SUPABASE}/rest/v1/rpc/session_ok`;
const SESSIONS_RPC = `${SUPABASE}/rest/v1/rpc/my_sessions`;
const DOCUMENT_FILES = `${SUPABASE}/storage/v1/object/documents`;
const PICTURE_FILES = `${SUPABASE}/storage/v1/object/attachments`;

/** A token whose session signed in `minutesAgo` minutes ago, as Supabase's `amr` says. */
function signedInToken(minutesAgo: number): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000) - minutesAgo * 60;
  return signToken(keys, { claims: { amr: [{ method: 'oauth', timestamp }] } });
}

/** A stand-in for the ACCOUNT_LIMITER binding: it allows, refuses or fails, and keeps the keys. */
function limiter(outcome: boolean | Error) {
  const keys: string[] = [];
  return {
    keys,
    limit({ key }: RateLimitOptions): Promise<RateLimitOutcome> {
      keys.push(key);
      return outcome instanceof Error
        ? Promise.reject(outcome)
        : Promise.resolve({ success: outcome });
    },
  };
}

interface CallOptions {
  readonly token?: string;
  readonly body?: unknown;
  readonly bindings?: Partial<Cloudflare.Env>;
}

function call(method: 'GET' | 'DELETE', path: string, options: CallOptions = {}) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `${BASE}${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${options.token ?? token}`,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    },
    options.bindings ? { ...env, ...options.bindings } : env,
  );
}

const exportData = (options?: CallOptions) => call('GET', '/export', options);
const deleteAccount = (options: CallOptions) => call('DELETE', '', options);

const errorOf = async (response: Response) =>
  ErrorEnvelopeSchema.parse(await response.json()).error;

const EXPORTED = JSON.stringify({
  format: 'nexus-export',
  version: 1,
  exported_at: '2026-12-15T10:00:00+00:00',
  account_id: USER_ID,
  messages: [{ content: 'Tea grows on hills ☕' }],
});

describe('GET /api/v1/me/export', () => {
  it('passes the database’s JSON on unchanged, as a download, read with the user’s token', async () => {
    const requests = interceptFetch((request) =>
      request.url.href === EXPORT_RPC
        ? new Response(EXPORTED, { headers: { 'content-type': 'application/json' } })
        : unexpected(request),
    );
    const response = await exportData();

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(EXPORTED);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="nexus-ai-data-\d{4}-\d{2}-\d{2}\.json"$/u,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');

    const [rpc] = requests;
    expect(requests).toHaveLength(1);
    expect(rpc?.method).toBe('POST');
    expect(rpc?.headers.get('authorization')).toBe(`Bearer ${token}`);
    // The publishable key, never the secret one: Row Level Security decides what is read.
    expect(rpc?.headers.get('apikey')).toBe('sb_publishable_test');
  });

  it('says to sign in again when the database refuses the token', async () => {
    interceptFetch(() => json({ code: 'PGRST301', message: 'JWT expired' }, { status: 401 }));
    const response = await exportData();
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe('unauthorized');
  });

  it.each([
    ['fails', () => json({ code: '57014', message: 'canceling statement' }, { status: 500 })],
    [
      'cannot be reached',
      (): Response => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('answers 503, to try again, when the database %s', async (_name, answer) => {
    interceptFetch(answer);
    const response = await exportData();
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toMatchObject({
      code: 'provider_unavailable',
      message: 'Your data couldn’t be gathered right now. Try again.',
      retryable: true,
    });
  });

  it('allows 3 a minute per person; past that, nothing is read', async () => {
    const requests = interceptFetch(unexpected);
    const refusing = limiter(false);
    const response = await exportData({ bindings: { ACCOUNT_LIMITER: refusing } });
    expect(response.status).toBe(429);
    expect((await errorOf(response)).code).toBe('rate_limited');
    expect(refusing.keys).toEqual([USER_ID]);
    expect(requests).toHaveLength(0);
  });

  it('goes ahead when the limiter cannot be asked', async () => {
    interceptFetch(() => new Response(EXPORTED));
    const response = await exportData({
      bindings: { ACCOUNT_LIMITER: limiter(new Error('The limiter is down')) },
    });
    expect(response.status).toBe(200);
  });
});

/**
 * Auth, PostgREST and Storage stand-ins for a deletion; `auth` is Auth's answer, and
 * `sessionOk` the database's on whether this session is still allowed.
 */
function fakeDeletion(
  auth: () => Response = () => new Response(null, { status: 200 }),
  sessionOk: () => Response = () => json(true),
) {
  return interceptFetch((request) => {
    if (request.url.href === SESSION_OK_RPC) return sessionOk();
    if (request.url.href === ADMIN_USER) return auth();
    if (request.url.href === DELETED_RPC) {
      return json({
        documents: [`${USER_ID}/d1/notes.pdf`],
        attachments: [`${USER_ID}/p1/photo.png`, `${USER_ID}/p2/cat.webp`],
      });
    }
    if (request.url.href === DOCUMENT_FILES || request.url.href === PICTURE_FILES) {
      return json([]);
    }
    return unexpected(request);
  });
}

const CONFIRMED = { confirmation: 'DELETE' };
const find = (requests: RecordedRequest[], href: string) =>
  requests.find((request) => request.url.href === href);

describe('DELETE /api/v1/me', () => {
  it('deletes the account with the secret key, records it, then deletes its files', async () => {
    const requests = fakeDeletion();
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });

    expect(response.status).toBe(204);
    expect(requests.map((request) => `${request.method} ${request.url.href}`)).toEqual([
      `POST ${SESSION_OK_RPC}`,
      `DELETE ${ADMIN_USER}`,
      `POST ${DELETED_RPC}`,
      `DELETE ${DOCUMENT_FILES}`,
      `DELETE ${PICTURE_FILES}`,
    ]);
    // The session check is the user's own: their token, so the database sees their session.
    const check = find(requests, SESSION_OK_RPC);
    expect(check?.headers.get('authorization')).toMatch(/^Bearer /);
    expect(check?.headers.get('apikey')).toBe('sb_publishable_test');
    const auth = find(requests, ADMIN_USER);
    expect(auth?.headers.get('apikey')).toBe('sb_secret_test');
    // The secret key is never sent as a bearer token, and the user's token isn't sent at all.
    expect(auth?.headers.get('authorization')).toBeNull();
    expect(JSON.parse(find(requests, DELETED_RPC)?.body ?? '')).toEqual({ p_user_id: USER_ID });
    expect(JSON.parse(find(requests, DOCUMENT_FILES)?.body ?? '')).toEqual({
      prefixes: [`${USER_ID}/d1/notes.pdf`],
    });
    expect(JSON.parse(find(requests, PICTURE_FILES)?.body ?? '')).toEqual({
      prefixes: [`${USER_ID}/p1/photo.png`, `${USER_ID}/p2/cat.webp`],
    });
  });

  it('finishes the job when the account was already deleted by an earlier try', async () => {
    const requests = fakeDeletion(() => json({ error_code: 'user_not_found' }, { status: 404 }));
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });
    expect(response.status).toBe(204);
    expect(find(requests, DELETED_RPC)).toBeDefined();
  });

  it('answers 503, deleting nothing else, when Auth fails twice', async () => {
    const requests = fakeDeletion(() => json({ msg: 'down' }, { status: 500 }));
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toMatchObject({
      code: 'provider_unavailable',
      message: 'Your account couldn’t be deleted right now. Try again.',
    });
    expect(requests.map((request) => request.url.href)).toEqual([
      SESSION_OK_RPC,
      ADMIN_USER,
      ADMIN_USER,
    ]);
  });

  it('tries once more after a server error, such as a deadlock with an answer being saved', async () => {
    let tries = 0;
    const requests = fakeDeletion(() => {
      tries += 1;
      return tries === 1
        ? json({ error_code: 'unexpected_failure' }, { status: 500 })
        : new Response(null, { status: 200 });
    });
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });
    expect(response.status).toBe(204);
    expect(requests.filter((request) => request.url.href === ADMIN_USER)).toHaveLength(2);
    expect(find(requests, DELETED_RPC)).toBeDefined();
  });

  it('doesn’t try again after a refusal that another try wouldn’t change', async () => {
    const requests = fakeDeletion(() => json({ msg: 'forbidden' }, { status: 403 }));
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });
    expect(response.status).toBe(503);
    expect(requests.filter((request) => request.url.href === ADMIN_USER)).toHaveLength(1);
  });

  it.each([
    ['signed out from another device', () => json(false)],
    ['expired, says the database', () => json({ code: 'PGRST303' }, { status: 401 })],
  ])('deletes nothing when this session is %s', async (_name, sessionOk) => {
    const requests = fakeDeletion(undefined, sessionOk);
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });
    expect(response.status).toBe(401);
    expect(await errorOf(response)).toMatchObject({ code: 'unauthorized' });
    expect(requests.map((request) => request.url.href)).toEqual([SESSION_OK_RPC]);
  });

  it('still answers 204 when Storage fails: the hourly cleanup deletes the files', async () => {
    interceptFetch((request) => {
      if (request.url.href === SESSION_OK_RPC) return json(true);
      if (request.url.href === ADMIN_USER) return new Response(null, { status: 200 });
      if (request.url.href === DELETED_RPC) return json({ documents: ['x/a'], attachments: [] });
      return json({ message: 'down' }, { status: 503 });
    });
    const response = await deleteAccount({ token: await signedInToken(2), body: CONFIRMED });
    expect(response.status).toBe(204);
  });

  it.each([
    ['no sign-in time', () => signToken(keys)],
    ['a sign-in 16 minutes ago', () => signedInToken(16)],
    ['a sign-in "from the future"', () => signedInToken(-5)],
    [
      'a sign-in time that is not a number',
      () =>
        signToken(keys, {
          claims: { amr: [{ method: 'oauth', timestamp: String(Math.floor(Date.now() / 1000)) }] },
        }),
    ],
  ])('asks for a new sign-in, touching nothing, with %s', async (_name, makeToken) => {
    const requests = interceptFetch(unexpected);
    const response = await deleteAccount({ token: await makeToken(), body: CONFIRMED });
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toMatchObject({
      code: 'recent_sign_in_required',
      message: expect.stringContaining('sign in again first') as unknown,
      retryable: false,
    });
    expect(requests).toHaveLength(0);
  });

  it('takes the latest of several sign-in times, as after a second factor', async () => {
    fakeDeletion();
    const now = Math.floor(Date.now() / 1000);
    const response = await deleteAccount({
      token: await signToken(keys, {
        claims: {
          amr: [
            { method: 'oauth', timestamp: now - 3600 },
            { method: 'totp', timestamp: now - 60 },
          ],
        },
      }),
      body: CONFIRMED,
    });
    expect(response.status).toBe(204);
  });

  it.each([
    ['without the typed confirmation', undefined],
    ['with a different word', { confirmation: 'delete' }],
    ['naming an account to delete', { ...CONFIRMED, userId: USER_ID }],
  ])('rejects a request %s, touching nothing', async (_name, body) => {
    const requests = interceptFetch(unexpected);
    const response = await deleteAccount({ token: await signedInToken(2), body });
    expect(response.status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it('allows 3 a minute per person; past that, nothing is deleted', async () => {
    const requests = interceptFetch(unexpected);
    const response = await deleteAccount({
      token: await signedInToken(2),
      body: CONFIRMED,
      bindings: { ACCOUNT_LIMITER: limiter(false) },
    });
    expect(response.status).toBe(429);
    expect(requests).toHaveLength(0);
  });
});

function getSessions() {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `${BASE}/sessions`,
    { headers: { authorization: `Bearer ${token}` } },
    env,
  );
}

describe('GET /api/v1/me/sessions', () => {
  const THIS_DEVICE = '22222222-2222-4222-8222-222222222222';
  const OTHER_DEVICE = '33333333-3333-4333-8333-333333333333';

  it('lists the devices from the database, read with the user’s token', async () => {
    const requests = interceptFetch((request) =>
      request.url.href === SESSIONS_RPC
        ? json([
            {
              id: THIS_DEVICE,
              created_at: '2026-12-15T08:00:00.123456+00:00',
              last_active_at: '2026-12-15T09:30:00+00:00',
              user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0',
              current: true,
            },
            {
              id: OTHER_DEVICE,
              created_at: '2026-12-01T10:00:00+00:00',
              last_active_at: '2026-12-02T10:00:00+00:00',
              user_agent: '',
              current: false,
            },
          ])
        : unexpected(request),
    );

    const response = await getSessions();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      sessions: [
        {
          id: THIS_DEVICE,
          createdAt: '2026-12-15T08:00:00.123Z',
          lastActiveAt: '2026-12-15T09:30:00.000Z',
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0',
          current: true,
        },
        {
          id: OTHER_DEVICE,
          createdAt: '2026-12-01T10:00:00.000Z',
          lastActiveAt: '2026-12-02T10:00:00.000Z',
          userAgent: null,
          current: false,
        },
      ],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('says to sign in again when the database refuses the token', async () => {
    interceptFetch(() => json({ code: 'PGRST303', message: 'JWT expired' }, { status: 401 }));
    const response = await getSessions();
    expect(response.status).toBe(401);
  });
});
