import { connect } from 'node:tls';
import { expect, test } from '@playwright/test';
import { SMOKE_URL } from '../../playwright.smoke.config';

/**
 * The live site, read-only (Phase 11, task 6): what a visitor, or someone probing it, gets.
 * Nothing here signs in or changes anything. The local suites test the same controls in depth;
 * these check that the deploy really serves them.
 */

const SITE = new URL(SMOKE_URL);
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '');
const PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';

/** What every page gets (apps/web/public/_headers). */
const SITE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cross-origin-opener-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-frame-options': 'DENY',
};

/** What every API response gets (apps/api/src/middleware/security-headers.ts). */
const API_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
};

test.describe('the live site', () => {
  test('the API is up, in production, serving the deployed commit', async ({ request }) => {
    const response = await request.get('/api/v1/health');
    expect(response.status()).toBe(200);
    expect(response.headers()).toMatchObject(API_HEADERS);
    const body = (await response.json()) as {
      status: string;
      environment: string;
      version: string;
    };
    expect(body).toMatchObject({ status: 'ok', environment: 'production' });
    const expected = process.env.NEXUS_SMOKE_VERSION;
    if (expected) expect(body.version).toBe(expected);
    else expect(body.version).not.toBe('dev');
  });

  for (const page of ['/', '/sign-in', '/terms', '/privacy', '/chat']) {
    test(`${page} loads with the site's headers and the hosted project's policy`, async ({
      request,
    }) => {
      const response = await request.get(page);
      expect(response.status()).toBe(200);
      const headers = response.headers();
      expect(headers).toMatchObject(SITE_HEADERS);
      // The header forbids framing; the page's own policy (apps/web/scripts/csp.ts) is in it.
      expect(headers['content-security-policy']).toBe("frame-ancestors 'none'");
      const html = await response.text();
      const policy =
        /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
      expect(policy).toContain("default-src 'self'");
      if (SUPABASE_URL) expect(policy).toContain(`connect-src 'self' ${SUPABASE_URL}/auth/v1/`);
      // Nothing local reached the live build.
      for (const local of ['127.0.0.1', 'localhost:', '1x00000000000000000000AA']) {
        expect(html).not.toContain(local);
      }
    });
  }

  test('a page that doesn’t exist is a 404 page', async ({ request }) => {
    const response = await request.get('/no-such-page-here');
    expect(response.status()).toBe(404);
  });

  for (const path of [
    '/.git/HEAD',
    '/.git/config',
    '/.env',
    '/.env.local',
    '/.dev.vars',
    '/wrangler.jsonc',
    '/package.json',
    '/_headers',
  ]) {
    test(`${path} isn't served`, async ({ request }) => {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status()).toBe(404);
      const body = await response.text();
      expect(body).not.toMatch(/ref: refs\/|\[core\]|SUPABASE_|"compatibility_date"/);
    });
  }

  test('the API refuses a request without a valid sign-in', async ({ request }) => {
    for (const authorization of [undefined, 'Bearer not-a-token', 'Basic dXNlcjpwYXNz']) {
      const response = await request.get('/api/v1/me', {
        headers: authorization ? { authorization } : {},
      });
      expect(response.status(), authorization ?? 'no header').toBe(401);
      expect(response.headers()).toMatchObject(API_HEADERS);
    }
    const missing = await request.get('/api/v1/no-such-route');
    expect(missing.status()).toBe(404);
  });

  test('another site’s scripts may not call the API', async ({ request }) => {
    const response = await request.fetch('/api/v1/me', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(response.headers()['access-control-allow-origin']).toBeUndefined();
  });

  test('old TLS versions are refused, TLS 1.2 and 1.3 work', async () => {
    const handshake = (min: 'TLSv1' | 'TLSv1.2', max: 'TLSv1.1' | 'TLSv1.3') =>
      new Promise<string>((resolve) => {
        const socket = connect({
          host: SITE.hostname,
          port: 443,
          servername: SITE.hostname,
          minVersion: min,
          maxVersion: max,
        });
        socket.setTimeout(10_000, () => {
          socket.destroy();
          resolve('timeout');
        });
        socket.once('secureConnect', () => {
          const version = socket.getProtocol() ?? 'unknown';
          socket.end();
          resolve(version);
        });
        socket.once('error', () => {
          resolve('refused');
        });
      });
    // Node may refuse to offer TLS 1.0/1.1 itself (its OpenSSL security level): either way no
    // connection below 1.2 is made.
    expect(await handshake('TLSv1', 'TLSv1.1')).toBe('refused');
    expect(['TLSv1.2', 'TLSv1.3']).toContain(await handshake('TLSv1.2', 'TLSv1.3'));
  });
});

test.describe('the hosted sign-in', () => {
  test.skip(!SUPABASE_URL || !PUBLISHABLE_KEY, 'Needs the hosted project’s public settings.');

  test('offers GitHub and Google only: no email, phone or anonymous sign-in', async ({
    request,
  }) => {
    const response = await request.get(`${SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: PUBLISHABLE_KEY },
    });
    expect(response.status()).toBe(200);
    const settings = (await response.json()) as {
      external: Record<string, boolean>;
      disable_signup: boolean;
    };
    const enabled = Object.entries(settings.external)
      .filter(([, on]) => on)
      .map(([name]) => name)
      .sort();
    expect(enabled.every((name) => name === 'github' || name === 'google')).toBe(true);
    expect(enabled).toContain('github');
  });

  test('“Continue with GitHub” goes to GitHub, coming back through the hosted project', async ({
    page,
  }) => {
    await page.goto('/sign-in');
    const button = page.getByRole('button', { name: 'Continue with GitHub' });
    await expect(button).toBeVisible();
    // Supabase answers with a redirect to GitHub's authorize page; nothing signs in. Redirects
    // don't pass through page.route, so watch every request instead.
    let authorize: URL | undefined;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.hostname === 'github.com' && url.pathname === '/login/oauth/authorize') {
        authorize ??= url;
      }
    });
    await button.click();
    await expect.poll(() => authorize?.pathname).toBe('/login/oauth/authorize');
    expect(authorize?.searchParams.get('redirect_uri')).toBe(`${SUPABASE_URL}/auth/v1/callback`);
  });
});
