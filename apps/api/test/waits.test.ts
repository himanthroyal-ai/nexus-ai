import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { countedStub, countingWaits, noWaits, timed } from '../src/waits';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The request's access-log line, with the request made by `send`. */
async function logged(send: () => Response | Promise<Response>) {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const response = await send();
  const lines = logSpy.mock.calls.map(([entry]) => entry as Record<string, unknown>);
  return { response, line: lines.find((entry) => entry.message === 'request') };
}

const app = () => createApp({ auth: { keySet: () => keys.keySet } });

describe("a request's waits, in its log line", () => {
  it('counts no waits for health, which reaches neither the database nor an object', async () => {
    const { response, line } = await logged(() =>
      app().request('https://nexus.example/api/v1/health', {}, env),
    );
    expect(response.status).toBe(200);
    expect(line).toMatchObject({ dbCalls: 0, dbMs: 0, objectCalls: 0, objectMs: 0 });
  });

  it('counts each database call a signed-in read makes, and nothing about it', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(`${PROJECT_URL}/rest/v1/projects`) ? json([]) : json([]),
    );
    const { response, line } = await logged(() =>
      app().request(
        'https://nexus.example/api/v1/projects',
        { headers: { authorization: `Bearer ${token}` } },
        env,
      ),
    );
    expect(response.status).toBe(200);
    const toDatabase = requests.filter((request) => request.url.href.startsWith(PROJECT_URL));
    expect(toDatabase.length).toBeGreaterThan(0);
    expect(line).toMatchObject({ dbCalls: toDatabase.length, objectCalls: 0 });
    expect(line?.dbMs).toEqual(expect.any(Number));
    // Counts and times only: no address, token or query.
    expect(JSON.stringify(line)).not.toMatch(/supabase|Bearer|rest\/v1/);
  });
});

describe('timed and countedStub', () => {
  it('count only inside a request, and keep counting when a call fails', async () => {
    await expect(timed('db', () => Promise.resolve(1))).resolves.toBe(1);
    const waits = noWaits();
    await countingWaits(waits, async () => {
      await timed('db', () => Promise.resolve('a'));
      await expect(timed('db', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    });
    expect(waits.db.calls).toBe(2);
    expect(waits.objects.calls).toBe(0);
  });

  it("wraps a stub's named methods and leaves its other members alone", async () => {
    const dispose = Symbol('dispose');
    const stub = {
      id: 'coordinator',
      snapshot: (models: string[]) => Promise.resolve(models.length),
      [dispose]: () => 'disposed',
    };
    const counted = countedStub(stub);
    const waits = noWaits();
    const result = await countingWaits(waits, () => counted.snapshot(['a', 'b']));
    expect(result).toBe(2);
    expect(waits.objects.calls).toBe(1);
    expect(counted.id).toBe('coordinator');
    expect(counted[dispose]()).toBe('disposed');
  });
});
