import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, deleteMyAccount, downloadMyData } from '@/lib/api';

// Stands in for the Supabase Auth client: only the session calls the API helper makes.
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ authClient: () => auth }));

const TOKEN = 'token-1';
const failure = (status: number, code: string) =>
  new Response(
    JSON.stringify({
      error: { code, message: 'No.', traceId: 't'.repeat(32), retryable: false },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  auth.getSession.mockResolvedValue({ data: { session: { access_token: TOKEN } }, error: null });
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const lastRequest = () => {
  const [input, init] = fetchMock.mock.calls.at(-1) ?? [];
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  return { url: url ?? '', init: init ?? {} };
};

describe('downloadMyData', () => {
  it('fetches the export with the user’s token, and names the file as the server does', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"format":"nexus-export"}', {
        headers: {
          'content-type': 'application/json',
          'content-disposition': 'attachment; filename="nexus-ai-data-2026-12-15.json"',
        },
      }),
    );
    const { blob, filename } = await downloadMyData();
    expect(await blob.text()).toBe('{"format":"nexus-export"}');
    expect(filename).toBe('nexus-ai-data-2026-12-15.json');
    const { url, init } = lastRequest();
    expect(url).toMatch(/\/api\/v1\/me\/export$/u);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('names the file itself when the server’s name can’t be read, or isn’t a plain name', async () => {
    for (const disposition of [null, 'attachment; filename="../../evil.sh"']) {
      fetchMock.mockResolvedValueOnce(
        new Response('{}', disposition ? { headers: { 'content-disposition': disposition } } : {}),
      );
      expect((await downloadMyData()).filename).toMatch(/^nexus-ai-data-\d{4}-\d{2}-\d{2}\.json$/u);
    }
  });

  it('throws the server’s error', async () => {
    fetchMock.mockResolvedValue(failure(429, 'rate_limited'));
    const error: unknown = await downloadMyData().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).body?.code).toBe('rate_limited');
  });
});

describe('deleteMyAccount', () => {
  it('sends the typed confirmation, with the user’s token', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await deleteMyAccount();
    const { url, init } = lastRequest();
    expect(url).toMatch(/\/api\/v1\/me$/u);
    expect(init.method).toBe('DELETE');
    expect(init.body).toBe('{"confirmation":"DELETE"}');
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('throws the server’s refusal, so the page can ask for a new sign-in', async () => {
    fetchMock.mockResolvedValue(failure(403, 'recent_sign_in_required'));
    const error: unknown = await deleteMyAccount().catch((caught: unknown) => caught);
    expect((error as ApiError).body?.code).toBe('recent_sign_in_required');
  });
});
