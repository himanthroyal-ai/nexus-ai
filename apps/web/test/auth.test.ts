import { describe, expect, it, vi } from 'vitest';
import {
  enabledProviders,
  rememberReturnPath,
  safeReturnPath,
  takeReturnPath,
  withoutProviderTokens,
} from '@/lib/auth';

describe('safeReturnPath', () => {
  it.each([
    ['/', '/'],
    ['/c/123', '/c/123'],
    ['/c/123?tab=files#end', '/c/123?tab=files#end'],
    ['/projects/a%20b', '/projects/a%20b'],
  ])('keeps the path %s on this site', (input, expected) => {
    expect(safeReturnPath(input)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [''],
    ['c/123'],
    ['https://evil.example/'],
    ['//evil.example/'],
    ['/\\evil.example'],
    ['/\t/evil.example'],
    ['/\n/evil.example'],
    ['javascript:alert(1)'],
    [' /c/123'],
  ])('sends %j to the home page instead', (input) => {
    expect(safeReturnPath(input)).toBe('/');
  });

  it.each([['/sign-in'], ['/sign-in/'], ['/onboarding'], ['/auth/callback?code=x']])(
    'does not send people back into the sign-in steps (%s)',
    (input) => {
      expect(safeReturnPath(input)).toBe('/');
    },
  );
});

describe('return path storage', () => {
  it('remembers one safe path, once', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });

    rememberReturnPath('/c/42?x=1');
    expect(takeReturnPath()).toBe('/c/42?x=1');
    expect(takeReturnPath()).toBe('/');

    rememberReturnPath('https://evil.example/');
    expect(takeReturnPath()).toBe('/');
  });
});

describe('withoutProviderTokens', () => {
  it('drops the provider’s tokens from a stored session and keeps everything else', () => {
    const session = {
      access_token: 'access',
      refresh_token: 'refresh',
      provider_token: 'github-access',
      provider_refresh_token: 'github-refresh',
      user: { id: 'user-1' },
    };
    expect(JSON.parse(withoutProviderTokens(JSON.stringify(session)))).toEqual({
      access_token: 'access',
      refresh_token: 'refresh',
      user: { id: 'user-1' },
    });
  });

  it('leaves anything else exactly as it was', () => {
    for (const value of ['{"access_token":"a"}', '"verifier/PKCE"', '[1,2]', 'null', 'not json']) {
      expect(withoutProviderTokens(value)).toBe(value);
    }
  });
});

describe('enabledProviders', () => {
  it('lists the switched-on providers in display order, with the publishable key', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        Response.json({ external: { google: true, github: true, apple: true, email: false } }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(enabledProviders()).resolves.toEqual(['github', 'google']);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toMatch(/\/auth\/v1\/settings$/);
    expect(init?.headers).toHaveProperty('apikey');
  });

  it('lists nothing when no provider is switched on', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ external: { github: false } })));
    await expect(enabledProviders()).resolves.toEqual([]);
  });

  it('fails when the auth server answers with an error or an unexpected shape', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('down', { status: 503 })));
    await expect(enabledProviders()).rejects.toThrow('503');

    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ nope: 1 })));
    await expect(enabledProviders()).rejects.toThrow();
  });
});
