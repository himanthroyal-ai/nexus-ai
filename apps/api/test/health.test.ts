import { HealthResponseSchema } from '@nexus/shared';
import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { WARM_UP_MS, warmUp } from './helpers/worker';

const ORIGIN = 'https://nexus.example';

beforeAll(warmUp, WARM_UP_MS);

describe('GET /api/v1/health', () => {
  it('returns a contract-valid body from the real Worker entry point', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/v1/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    const body = HealthResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ status: 'ok', service: 'nexus-api', environment: 'production' });
    expect(body.version).toBe('dev');
  });

  it('sends security headers and no-store', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/v1/health`);

    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  it('sends no CORS headers in production, even when asked cross-origin', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/v1/health`, {
      headers: { origin: 'https://evil.example' },
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});
