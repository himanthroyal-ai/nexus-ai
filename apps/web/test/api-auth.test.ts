import { AuthApiError, AuthRetryableFetchError } from '@supabase/auth-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError, apiRequest, completeOnboarding, fetchMe } from '@/lib/api';

// Stands in for the Supabase Auth client: only the session calls the API helper makes.
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ authClient: () => auth }));

const session = (token: string) => ({ data: { session: { access_token: token } }, error: null });
const noSession = { data: { session: null }, error: null };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const refused = () =>
  jsonResponse(
    {
      error: {
        code: 'unauthorized',
        message: 'Sign in to continue.',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        retryable: false,
      },
    },
    401,
  );

const me = {
  profile: {
    id: '11111111-1111-4111-8111-111111111111',
    displayName: 'Ada',
    avatarUrl: null,
    timezone: null,
  },
  preferences: {
    customInstructions: '',
    responseStyle: 'balanced',
    preferredLanguage: 'und',
    defaultModel: 'auto',
    memoryEnabled: true,
    memoryAutoExtract: true,
    webSearchDefault: false,
    allowTrainingProviders: false,
    theme: 'system',
  },
  onboarded: true,
  isAdmin: false,
};

interface Call {
  url: string;
  init: RequestInit;
}

/** Replaces fetch with one that answers with `responses`, in order, and records each call. */
function answerWith(...responses: (() => Response)[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[calls.length - 1];
    if (!next) throw new Error(`Unexpected request ${String(calls.length)} to ${url}`);
    return Promise.resolve(next());
  });
  return calls;
}

const header = (call: Call | undefined, name: string) =>
  (call?.init.headers as Record<string, string> | undefined)?.[name];

beforeEach(() => {
  auth.getSession.mockResolvedValue(session('token-1'));
  auth.refreshSession.mockResolvedValue(session('token-2'));
  auth.signOut.mockResolvedValue({ error: null });
});

describe('apiRequest', () => {
  it('sends the session token and returns the parsed reply', async () => {
    const calls = answerWith(() => jsonResponse(me));

    await expect(fetchMe()).resolves.toEqual(me);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/v1/me');
    expect(calls[0]?.init.method).toBe('GET');
    expect(header(calls[0], 'authorization')).toBe('Bearer token-1');
    expect(header(calls[0], 'content-type')).toBeUndefined();
  });

  it('sends a body as JSON', async () => {
    const calls = answerWith(() => jsonResponse(me));
    const body = {
      turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX',
      confirmAdult: true as const,
      termsVersion: '2026-12-11' as const,
      allowTrainingProviders: false,
    };

    await completeOnboarding(body);
    expect(calls[0]?.url).toBe('/api/v1/me/onboarding');
    expect(calls[0]?.init.method).toBe('POST');
    expect(header(calls[0], 'content-type')).toBe('application/json');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual(body);
  });

  it('refuses to call the API without a session', async () => {
    auth.getSession.mockResolvedValue(noSession);
    const calls = answerWith();

    const failure = await fetchMe().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 401, message: 'Sign in to continue.' });
    expect(calls).toHaveLength(0);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('refreshes the session once and repeats the call when the token is refused', async () => {
    const calls = answerWith(refused, () => jsonResponse(me));

    await expect(fetchMe()).resolves.toEqual(me);
    expect(calls.map((call) => header(call, 'authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ]);
    expect(auth.refreshSession).toHaveBeenCalledOnce();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('signs this device out when the refreshed token is refused too', async () => {
    const calls = answerWith(refused, refused);

    await expect(fetchMe()).rejects.toMatchObject({
      status: 401,
      message: 'Your session has ended. Sign in again.',
    });
    expect(calls).toHaveLength(2);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('signs out without repeating the call when the session cannot be refreshed', async () => {
    auth.refreshSession.mockResolvedValue({
      data: { session: null, user: null },
      error: new AuthApiError(
        'Invalid Refresh Token: Refresh Token Not Found',
        400,
        'refresh_token_not_found',
      ),
    });
    const calls = answerWith(refused);

    await expect(fetchMe()).rejects.toMatchObject({ status: 401 });
    expect(calls).toHaveLength(1);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('keeps the session when the auth server cannot be reached', async () => {
    const offline = new AuthRetryableFetchError('Failed to fetch', 0);
    auth.refreshSession.mockResolvedValue({ data: { session: null, user: null }, error: offline });
    answerWith(refused);

    await expect(fetchMe()).rejects.toBe(offline);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('passes other failures through without touching the session', async () => {
    answerWith(() =>
      jsonResponse(
        {
          error: {
            code: 'forbidden',
            message: 'The security check failed. Please try it again.',
            traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
            retryable: false,
          },
        },
        403,
      ),
    );

    await expect(fetchMe()).rejects.toMatchObject({
      status: 403,
      message: 'The security check failed. Please try it again.',
    });
    expect(auth.refreshSession).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('accepts an empty 204 reply', async () => {
    answerWith(() => new Response(null, { status: 204 }));
    await expect(apiRequest('/api/v1/x', z.undefined(), { method: 'DELETE' })).resolves.toBe(
      undefined,
    );
  });
});
