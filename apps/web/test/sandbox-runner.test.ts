import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunDone, SandboxEvent, WorkerEvent, WorkerRun } from '@/lib/sandbox/protocol';

/*
 * The sandbox's worker (lib/sandbox/runner.ts), loaded into this test as a worker loads it: what
 * it takes away from code, and JavaScript runs in the real QuickJS. Python needs Pyodide's files
 * from the site, so its runs are tested end to end (e2e/code.spec.ts); here, only its loading.
 */

const NETWORK = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'WebTransport',
  'importScripts',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
] as const;

type Scope = Record<string, unknown> & {
  onmessage: ((event: { data: WorkerRun }) => void) | null;
};
const scope = globalThis as unknown as Scope;
let posted: WorkerEvent[];

/** Stand-ins for the network functions, on the global object, as a worker has them. */
function giveNetwork() {
  for (const name of NETWORK) vi.stubGlobal(name, () => name);
}

/** Loads the runner afresh, as a new worker does. */
async function newWorker() {
  vi.resetModules();
  await import('@/lib/sandbox/runner');
}

/** Gives the worker a run, and resolves to what it said about it once it is done. */
async function run(
  code: string,
  { id = 'run-1', language = 'javascript', files = [], runMs = 5_000 }: Partial<WorkerRun> = {},
) {
  const from = posted.length;
  scope.onmessage?.({ data: { type: 'run', id, language, code, files, runMs } });
  await vi.waitFor(() => {
    expect(posted.slice(from).some((event) => event.type === 'done')).toBe(true);
  }, 20_000);
  const events = posted.slice(from) as SandboxEvent[];
  const output = events
    .flatMap((event) => (event.type === 'output' ? event.chunks : []))
    .reduce<Record<string, string>>((all, chunk) => {
      all[chunk.stream] = (all[chunk.stream] ?? '') + chunk.text;
      return all;
    }, {});
  return { events, output, done: events.at(-1) as RunDone };
}

beforeEach(() => {
  posted = [];
  vi.stubGlobal('postMessage', (message: WorkerEvent) => {
    posted.push(message);
  });
  giveNetwork();
});

afterEach(() => {
  scope.onmessage = null;
  Reflect.deleteProperty(globalThis, 'PYODIDE_DIR');
});

// Each test loads the real QuickJS, which takes longer on a busy computer under coverage.
describe('the sandbox worker', { timeout: 20_000 }, () => {
  it('takes every network function away before it says it has started', async () => {
    await newWorker();
    expect(posted).toEqual([{ type: 'started' }]);
    for (const name of NETWORK) expect(name in globalThis, name).toBe(false);
  });

  it('takes them from the prototypes the global object inherits from too', async () => {
    const original = Object.getPrototypeOf(globalThis) as object;
    // As in a worker, where they live on WorkerGlobalScope.prototype and EventTarget's.
    const inherited = Object.create(original) as Record<string, unknown>;
    inherited.fetch = () => 'inherited fetch';
    inherited.WebTransport = () => 'inherited WebTransport';
    Object.setPrototypeOf(globalThis, inherited);
    try {
      await newWorker();
      expect('fetch' in globalThis).toBe(false);
      expect('WebTransport' in globalThis).toBe(false);
      expect(Object.keys(inherited)).toEqual([]);
    } finally {
      Object.setPrototypeOf(globalThis, original);
    }
  });

  it('gives them back only while Python loads, never importScripts, and takes them again', async () => {
    await newWorker();
    // Python's files are found through PYODIDE_DIR, read as its load begins: see what it can see.
    const seen: string[][] = [];
    Object.defineProperty(globalThis, 'PYODIDE_DIR', {
      configurable: true,
      get() {
        seen.push(NETWORK.filter((name) => name in globalThis));
        throw new Error('Python’s files can’t be reached.');
      },
    });

    const { events, done } = await run('print(1)', { language: 'python' });
    expect(seen).toEqual([NETWORK.filter((name) => name !== 'importScripts')]);
    expect(events[0]).toEqual({ type: 'loading', id: 'run-1', language: 'python' });
    expect(done).toMatchObject({ outcome: 'failed', error: 'Python’s files can’t be reached.' });
    for (const name of NETWORK) expect(name in globalThis, name).toBe(false);

    // A load that failed is tried again by the next Python run, not remembered as failed.
    const again = await run('print(1)', { id: 'run-2', language: 'python' });
    expect(seen).toHaveLength(2);
    expect(again.events[0]).toEqual({ type: 'loading', id: 'run-2', language: 'python' });
    expect(again.done.outcome).toBe('failed');
    for (const name of NETWORK) expect(name in globalThis, name).toBe(false);
  });

  it('loads JavaScript with nothing given back', async () => {
    await newWorker();
    const seen: boolean[] = [];
    const watch = setInterval(() => seen.push(NETWORK.some((name) => name in globalThis)), 0);
    try {
      await run('1 + 1');
    } finally {
      clearInterval(watch);
    }
    expect(seen.some(Boolean)).toBe(false);
  });

  it('runs JavaScript: console output on its streams, and the last value', async () => {
    await newWorker();
    const first = await run(
      'console.log("a", 1, { b: [2] }); console.error("oops"); console.info("c"); ({ sum: 3 })',
    );
    expect(first.events.slice(0, 2)).toEqual([
      { type: 'loading', id: 'run-1', language: 'javascript' },
      { type: 'running', id: 'run-1' },
    ]);
    expect(first.output).toEqual({
      stdout: 'a 1 {\n  "b": [\n    2\n  ]\n}\nc\n',
      stderr: 'oops\n',
    });
    expect(first.done).toMatchObject({
      outcome: 'ok',
      value: '{\n  "sum": 3\n}',
      truncated: false,
    });

    // Loaded once: the next run doesn't say it is loading.
    const second = await run('"text"', { id: 'run-2' });
    expect(second.events[0]).toEqual({ type: 'running', id: 'run-2' });
    expect(second.done).toMatchObject({ outcome: 'ok', value: 'text' });
    expect((await run('undefined', { id: 'run-3' })).done).not.toHaveProperty('value');
    expect((await run('(() => 1)', { id: 'run-4' })).done).toMatchObject({ value: '() => 1' });
  });

  it('says what went wrong, where', async () => {
    await newWorker();
    const { done } = await run('const x = 1;\nnull.y;');
    expect(done.outcome).toBe('error');
    expect(done.error).toMatch(/^TypeError: cannot read property 'y' of null\n.*code\.js:2/s);
    expect((await run('throw "plain"', { id: 'run-2' })).done).toMatchObject({
      outcome: 'error',
      error: 'Uncaught plain',
    });
  });

  it('gives the code nothing of the worker’s, only console and its files as text', async () => {
    await newWorker();
    const { done } = await run(
      '[typeof fetch, typeof postMessage, typeof globalThis.onmessage, typeof require, files["data.csv"]]',
      { files: [{ name: 'data.csv', bytes: new TextEncoder().encode('a,b\n1,2\n') }] },
    );
    expect(JSON.parse(done.value ?? '')).toEqual([
      'undefined',
      'undefined',
      'undefined',
      'undefined',
      'a,b\n1,2\n',
    ]);
  });

  it('ends code that runs past its time', async () => {
    await newWorker();
    const { done } = await run('while (true) {}', { runMs: 300 });
    expect(done.outcome).toBe('timeout');
    // Its running time, without loading QuickJS: ended at its deadline, not long after.
    expect(done.ms).toBeGreaterThanOrEqual(250);
    expect(done.ms).toBeLessThan(3_000);
  });

  it('ends code that uses too much memory', async () => {
    await newWorker();
    // Filling 128 MB took 8 s under a full test run's load: the time limit must not come first.
    const memory = await run(
      'const kept = []; while (true) kept.push(new ArrayBuffer(1024 * 1024));',
      { runMs: 15_000 },
    );
    expect(memory.done.outcome).toBe('error');
    expect(memory.done.error).toMatch(/out of memory/i);
  });

  it('keeps at most 100,000 characters of output, and says it cut the rest', async () => {
    await newWorker();
    const { output, done } = await run(
      'console.log("x".repeat(60000)); console.log("y".repeat(60000))',
    );
    expect(output.stdout).toHaveLength(100_000);
    expect(output.stdout).toBe(`${'x'.repeat(60_000)}\n${'y'.repeat(39_999)}`);
    expect(done.truncated).toBe(true);
  });
});
