import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { WARM_UP_MS, warmUp } from './helpers/worker';

const URL_ = 'https://nexus.example/api/v1/health';
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

beforeAll(warmUp, WARM_UP_MS);

describe('tracing and access logs', () => {
  it('continues an incoming W3C trace', async () => {
    const response = await exports.default.fetch(URL_, {
      headers: { traceparent: `00-${TRACE_ID}-00f067aa0ba902b7-01` },
    });
    expect(response.headers.get('x-trace-id')).toBe(TRACE_ID);
  });

  it('starts a fresh trace when the header is missing or malformed', async () => {
    const a = await exports.default.fetch(URL_);
    const b = await exports.default.fetch(URL_, { headers: { traceparent: 'garbage' } });
    const idA = a.headers.get('x-trace-id');
    const idB = b.headers.get('x-trace-id');
    expect(idA).toMatch(/^[0-9a-f]{32}$/);
    expect(idB).toMatch(/^[0-9a-f]{32}$/);
    expect(idA).not.toBe(idB);
  });

  it('logs one structured line per request without the query string', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await exports.default.fetch(`${URL_}?token=secret-value`, {
      headers: { traceparent: `00-${TRACE_ID}-00f067aa0ba902b7-01` },
    });

    const lines = logSpy.mock.calls.map(([entry]) => entry as Record<string, unknown>);
    const access = lines.filter((entry) => entry.message === 'request');
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({
      level: 'info',
      traceId: TRACE_ID,
      parentId: '00f067aa0ba902b7',
      method: 'GET',
      path: '/api/v1/health',
      status: 200,
    });
    expect(JSON.stringify(lines)).not.toContain('secret-value');
  });
});
