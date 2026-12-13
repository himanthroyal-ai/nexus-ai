import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { resolveEnvironment } from '../src/middleware/request-context';

const DEV_ORIGIN = 'http://localhost:3100';
const devEnv = { ...env, ENVIRONMENT: 'development', DEV_WEB_ORIGIN: DEV_ORIGIN };

describe('development CORS', () => {
  it('allows the configured dev origin and exposes the trace id', async () => {
    const response = await createApp().request(
      '/api/v1/health',
      { headers: { origin: DEV_ORIGIN } },
      devEnv,
    );
    expect(response.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN);
    expect(response.headers.get('access-control-expose-headers')).toContain('x-trace-id');
  });

  it('answers preflight requests', async () => {
    const response = await createApp().request(
      '/api/v1/health',
      {
        method: 'OPTIONS',
        headers: {
          origin: DEV_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      },
      devEnv,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('allows every method the API documents', async () => {
    const app = createApp();
    const document = await (
      await app.request('/api/v1/openapi.json', {}, devEnv)
    ).json<{
      paths: Record<string, Record<string, unknown>>;
    }>();
    const methods = new Set(
      Object.values(document.paths).flatMap((operations) =>
        Object.keys(operations).map((method) => method.toUpperCase()),
      ),
    );
    expect(methods.has('PUT')).toBe(true);
    const response = await app.request(
      '/api/v1/health',
      {
        method: 'OPTIONS',
        headers: { origin: DEV_ORIGIN, 'access-control-request-method': 'PUT' },
      },
      devEnv,
    );
    const allowed = (response.headers.get('access-control-allow-methods') ?? '').split(',');
    for (const method of methods) expect(allowed).toContain(method);
  });

  it('stays off outside development even if an origin is configured', async () => {
    const response = await createApp().request(
      '/api/v1/health',
      { headers: { origin: DEV_ORIGIN } },
      { ...devEnv, ENVIRONMENT: 'production' },
    );
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('resolveEnvironment', () => {
  it('accepts known environments and treats anything else as production', () => {
    expect(resolveEnvironment('development')).toBe('development');
    expect(resolveEnvironment('test')).toBe('test');
    expect(resolveEnvironment('staging')).toBe('production');
    expect(resolveEnvironment(undefined)).toBe('production');
  });
});
