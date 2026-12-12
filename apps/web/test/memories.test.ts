import type { MemoryItem } from '@nexus/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchMemories,
  forgetEverything,
  forgetMemory,
  memoryUseText,
  searchMemories,
  updateMemory,
} from '@/lib/memories';

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ authClient: () => auth }));

const MEMORY: MemoryItem = {
  id: '00000000-0000-4000-8000-0000000000e1',
  kind: 'preference',
  content: 'Prefers metric units',
  pinned: false,
  createdAt: '2026-12-10T08:00:00.000Z',
  lastUsedAt: null,
  uses: 0,
  expiresAt: null,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function answerWith(...responses: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[calls.length - 1];
    if (!next) throw new Error(`Unexpected request to ${url}`);
    return Promise.resolve(next);
  });
  return calls;
}

beforeEach(() => {
  auth.getSession.mockResolvedValue({ data: { session: { access_token: 't1' } }, error: null });
});

describe('memory API calls', () => {
  it('lists, edits and forgets memories as the signed-in user', async () => {
    const calls = answerWith(
      json({ memories: [MEMORY], limit: 500 }),
      json({ ...MEMORY, pinned: true }),
      new Response(null, { status: 204 }),
      json({ forgotten: 3 }),
    );

    expect((await fetchMemories()).memories).toEqual([MEMORY]);
    expect((await updateMemory(MEMORY.id, { pinned: true })).pinned).toBe(true);
    await forgetMemory(MEMORY.id);
    expect(await forgetEverything()).toBe(3);

    expect(calls.map((call) => [call.url, call.init.method])).toEqual([
      ['/api/v1/memories', 'GET'],
      [`/api/v1/memories/${MEMORY.id}`, 'PATCH'],
      [`/api/v1/memories/${MEMORY.id}`, 'DELETE'],
      ['/api/v1/memories', 'DELETE'],
    ]);
    expect(JSON.parse(calls[1]?.init.body as string)).toEqual({ pinned: true });
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe('Bearer t1');
  });
});

describe('searchMemories', () => {
  const memories = [
    MEMORY,
    { ...MEMORY, id: 'b', content: 'Has a dog named Bruno' },
    { ...MEMORY, id: 'c', content: 'Walks the dog every morning' },
  ];

  it('keeps the memories with every word, ignoring case', () => {
    expect(searchMemories(memories, 'DOG').map((m) => m.id)).toEqual(['b', 'c']);
    expect(searchMemories(memories, 'dog bruno').map((m) => m.id)).toEqual(['b']);
    expect(searchMemories(memories, '   ')).toHaveLength(3);
    expect(searchMemories(memories, 'cat')).toEqual([]);
  });
});

describe('memoryUseText', () => {
  const options = { locale: 'en-GB', timeZone: 'UTC' };

  it('says how often a memory was used, and when an event is kept until', () => {
    expect(memoryUseText(MEMORY, options)).toBe('Not used yet');
    expect(
      memoryUseText({ ...MEMORY, uses: 1, lastUsedAt: '2026-12-11T09:30:00.000Z' }, options),
    ).toBe('Used once, last on 11 Dec 2026');
    expect(
      memoryUseText(
        {
          ...MEMORY,
          kind: 'episodic',
          uses: 4,
          lastUsedAt: '2026-12-11T09:30:00.000Z',
          expiresAt: '2027-03-10T08:00:00.000Z',
        },
        options,
      ),
    ).toBe('Used 4 times, last on 11 Dec 2026 · kept until 10 Mar 2027');
  });
});
