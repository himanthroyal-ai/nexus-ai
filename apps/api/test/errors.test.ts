import { createRoute, z } from '@hono/zod-openapi';
import { AppError, INTERNAL_ERROR_MESSAGE } from '@nexus/core';
import { ErrorEnvelopeSchema } from '@nexus/shared';
import { env, exports } from 'cloudflare:workers';
import { HTTPException } from 'hono/http-exception';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { validationErrorMessage } from '../src/errors';
import { WARM_UP_MS, warmUp } from './helpers/worker';

const ORIGIN = 'https://nexus.example';

async function envelope(response: Response) {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

beforeAll(warmUp, WARM_UP_MS);

describe('error envelope', () => {
  it('returns a JSON 404 for unknown API routes', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/v1/nope`);
    expect(response.status).toBe(404);
    const error = await envelope(response);
    expect(error).toMatchObject({ code: 'not_found', retryable: false });
    expect(error.traceId).toBe(response.headers.get('x-trace-id'));
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('hides the details of unexpected errors and logs them instead', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createApp();
    app.get('/api/v1/boom', () => {
      throw new Error('database password is hunter2');
    });

    const response = await app.request('/api/v1/boom', {}, env);

    expect(response.status).toBe(500);
    const error = await envelope(response);
    expect(error).toMatchObject({ code: 'internal', message: INTERNAL_ERROR_MESSAGE });
    expect(JSON.stringify(error)).not.toContain('hunter2');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'unhandled_error', traceId: error.traceId }),
    );
  });

  it('passes expected AppErrors through with their code and status', async () => {
    const app = createApp();
    app.get('/api/v1/limited', () => {
      throw new AppError('rate_limited', 'Slow down a little.');
    });

    const response = await app.request('/api/v1/limited', {}, env);

    expect(response.status).toBe(429);
    expect(await envelope(response)).toMatchObject({
      code: 'rate_limited',
      message: 'Slow down a little.',
      retryable: true,
    });
  });

  it("maps Hono's HTTPExceptions onto error codes", async () => {
    const app = createApp();
    app.get('/api/v1/too-big', () => {
      throw new HTTPException(413);
    });

    const response = await app.request('/api/v1/too-big', {}, env);

    expect(response.status).toBe(413);
    expect(await envelope(response)).toMatchObject({ code: 'payload_too_large' });
  });
});

describe('request validation errors', () => {
  const schema = z.object({ title: z.string().min(1), limit: z.number().int().max(50) });

  it('summarises the first issues without echoing input values', () => {
    const result = schema.safeParse({ title: '', limit: 999, secret: 'do-not-echo' });
    expect(result.success).toBe(false);
    if (result.success) return;
    const message = validationErrorMessage(result.error);
    expect(message).toMatch(/^Invalid request\. title: .+; limit: .+/);
    expect(message).not.toContain('do-not-echo');
  });

  it('turns failed validation into a 400 envelope and lets valid requests through', async () => {
    const app = createApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/echo',
        request: { query: z.object({ n: z.coerce.number().int().min(1) }) },
        responses: { 200: { description: 'ok' } },
      }),
      (c) => c.json({ n: c.req.valid('query').n }, 200),
    );

    const bad = await app.request('/api/v1/echo?n=0', {}, env);
    expect(bad.status).toBe(400);
    expect(await envelope(bad)).toMatchObject({ code: 'bad_request', retryable: false });

    const good = await app.request('/api/v1/echo?n=3', {}, env);
    expect(good.status).toBe(200);
    expect(await good.json()).toEqual({ n: 3 });
  });
});

describe('non-API paths', () => {
  it('are handed to the static assets instead of the JSON 404', async () => {
    // Only reachable if routing changes: run_worker_first sends just /api/* to the Worker.
    const response = await createApp().request('/some/page', {}, env);
    expect(response.headers.get('content-type') ?? '').not.toContain('application/json');
    expect(response.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
  });
});
