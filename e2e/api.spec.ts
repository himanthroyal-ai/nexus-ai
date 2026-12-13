import { expect, test } from '@playwright/test';
import { localSupabase } from './support/supabase';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

test.describe('API through the Worker', () => {
  test('health returns the contract shape and continues the trace', async ({ request }) => {
    const response = await request.get('/api/v1/health', {
      headers: { traceparent: `00-${TRACE_ID}-00f067aa0ba902b7-01` },
    });

    expect(response.status()).toBe(200);
    expect(response.headers()['x-trace-id']).toBe(TRACE_ID);
    expect(response.headers()['cache-control']).toBe('no-store');
    expect(await response.json()).toMatchObject({
      status: 'ok',
      service: 'nexus-api',
      environment: 'test',
    });
  });

  test('unknown API routes return the JSON error envelope', async ({ request }) => {
    const response = await request.get('/api/v1/does-not-exist');
    expect(response.status()).toBe(404);
    const body = (await response.json()) as { error: { code: string; traceId: string } };
    expect(body.error.code).toBe('not_found');
    expect(body.error.traceId).toBe(response.headers()['x-trace-id']);
  });

  test('pages carry the security headers and a hashed script policy', async ({ request }) => {
    const response = await request.get('/');
    const headers = response.headers();
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-security-policy']).toBe("frame-ancestors 'none'");

    const html = await response.text();
    expect(html).toMatch(/<meta http-equiv="Content-Security-Policy" content="[^"]*'sha256-/);
    expect(html).not.toContain('unsafe-eval');

    // The build read the same Supabase settings as the pages: only its Auth API, and Storage
    // through the two kinds of link our API signs for one file (sending it, reading it back).
    const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
    const connect = policy.split('; ').find((directive) => directive.startsWith('connect-src'));
    const { url } = localSupabase();
    expect(connect).toBe(
      `connect-src 'self' ${url}/auth/v1/ ${url}/storage/v1/object/upload/sign/ ` +
        `${url}/storage/v1/object/sign/`,
    );
  });
});
