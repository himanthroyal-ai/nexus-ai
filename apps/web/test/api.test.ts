import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError, apiGet, fetchHealth, statusMessage, UNREADABLE_REPLY } from '@/lib/api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const health = {
  status: 'ok',
  service: 'nexus-api',
  version: 'dev',
  environment: 'test',
  time: '2026-12-11T10:00:00.000Z',
};

describe('apiGet', () => {
  it('returns the parsed body on success and asks for JSON', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(health)));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchHealth()).resolves.toEqual(health);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/health',
      expect.objectContaining({ method: 'GET', headers: { accept: 'application/json' } }),
    );
  });

  it('turns an error envelope into an ApiError carrying the server message', async () => {
    const error = {
      code: 'rate_limited',
      message: 'Slow down',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      retryable: true,
    };
    vi.stubGlobal('fetch', () => Promise.resolve(jsonResponse({ error }, 429)));

    const failure = await fetchHealth().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ApiError);
    const apiError = failure as ApiError;
    expect(apiError.status).toBe(429);
    expect(apiError.message).toBe('Slow down');
    expect(apiError.body).toEqual(error);
    expect(apiError.retryable).toBe(true);
  });

  it('handles error responses that are not JSON', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('Bad gateway', { status: 502 })));

    const failure = (await fetchHealth().catch((e: unknown) => e)) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.body).toBeNull();
    expect(failure.message).toBe('NEXUS AI can’t be reached right now. Try again in a moment.');
    expect(failure.retryable).toBe(true);
  });

  it.each([
    [429, 'Too many requests just now. Wait a moment, then try again.'],
    [500, 'Something went wrong on our side. Try again in a moment.'],
    [503, 'NEXUS AI can’t be reached right now. Try again in a moment.'],
    [504, 'NEXUS AI can’t be reached right now. Try again in a moment.'],
    [404, 'That couldn’t be found. It may have been deleted.'],
    [409, 'That request couldn’t be completed (error 409). Reload the page and try again.'],
  ])('says in plain words what a %i without an envelope means', (status, message) => {
    expect(statusMessage(status)).toBe(message);
    expect(new ApiError(status, null).message).toBe(message);
  });

  it('treats a 4xx without an envelope as not retryable', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('nope', { status: 404 })));
    const failure = (await fetchHealth().catch((e: unknown) => e)) as ApiError;
    expect(failure.retryable).toBe(false);
  });

  it('rejects a success response whose shape breaks the contract', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(jsonResponse({ status: 'maybe' })));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(fetchHealth()).rejects.toThrow(UNREADABLE_REPLY);
    expect(warn).toHaveBeenCalledWith('unexpected_response_shape', '/api/v1/health');
  });

  it('validates against the schema it is given', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(jsonResponse({ n: 3 })));
    await expect(apiGet('/x', z.object({ n: z.number() }))).resolves.toEqual({ n: 3 });
  });

  it('aborts when the caller aborts', async () => {
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    const controller = new AbortController();
    const pending = fetchHealth({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('gives up after the timeout', async () => {
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    await expect(fetchHealth({ timeoutMs: 20 })).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
