// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SANDBOX_LIMITS, type SandboxRequest, type WorkerEvent } from '@/lib/sandbox/protocol';

/*
 * The sandbox frame's script (lib/sandbox/host.ts): which hello it takes a port from, and how it
 * keeps its worker to one run at a time and to its time. The worker is a stand-in; the real one,
 * with Pyodide and QuickJS, is tested end to end (e2e/code.spec.ts).
 */

class FakeWorker {
  static made: FakeWorker[] = [];
  readonly posted: unknown[] = [];
  terminated = false;
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeWorker.made.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  postMessage(message: unknown) {
    this.posted.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  /** The worker says something to the frame. */
  say(data: WorkerEvent | { type: 'load-failed'; error: string }) {
    for (const listener of this.listeners.get('message') ?? []) listener({ data });
  }

  /** The worker dies. */
  crash(message: string) {
    for (const listener of this.listeners.get('error') ?? []) {
      listener({ message, preventDefault: () => undefined });
    }
  }
}

/** The port the page hands over: what the frame sends on it, and a way to send it requests. */
function fakePort() {
  const sent: unknown[] = [];
  const port = {
    onmessage: null as ((event: { data: SandboxRequest }) => void) | null,
    postMessage: (message: unknown) => sent.push(message),
  };
  return { port, sent, request: (data: SandboxRequest) => port.onmessage?.({ data }) };
}

let parent: { postMessage: ReturnType<typeof vi.fn> };
let workerSources: string[];

/** A message event as the frame's window receives it. */
function hello(source: unknown, data: unknown, ports: unknown[]) {
  const event = new Event('message');
  Object.defineProperties(event, {
    source: { value: source },
    data: { value: data },
    ports: { value: ports },
  });
  window.dispatchEvent(event);
}

/** Loads the frame's script, as the frame does, and connects a port to it. */
async function connected() {
  await import('@/lib/sandbox/host');
  const page = fakePort();
  hello(parent, { type: 'connect' }, [page.port]);
  return page;
}

const RUN: SandboxRequest = {
  type: 'run',
  id: 'run-1',
  language: 'python',
  code: 'print(1)',
  files: [],
};

/** Lets the frame's promises settle. */
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  FakeWorker.made = [];
  workerSources = [];
  parent = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { value: parent, configurable: true });
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    void (blob as Blob).text().then((text) => workerSources.push(text));
    return 'blob:worker';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the sandbox frame', () => {
  // The first test loads the frame's script fresh, which can take more than the default 5 s when
  // every test file runs at once. If it timed out, the script would finish loading during the
  // next test and take that test's port, so it gets a longer limit.
  it(
    'tells its parent it has loaded, and takes a port from the parent only, once',
    {
      timeout: 30_000,
    },
    async () => {
      await import('@/lib/sandbox/host');
      expect(parent.postMessage).toHaveBeenCalledWith({ type: 'sandbox-loaded' }, '*');

      const other = fakePort();
      hello(window, { type: 'connect' }, [other.port]); // another window
      hello(parent, { type: 'hello' }, [other.port]); // not a connect
      hello(parent, { type: 'connect' }, []); // no port
      expect(other.port.onmessage).toBeNull();

      const page = fakePort();
      hello(parent, { type: 'connect' }, [page.port]);
      expect(page.sent).toEqual([{ type: 'ready' }]);

      const later = fakePort();
      hello(parent, { type: 'connect' }, [later.port]);
      expect(later.port.onmessage).toBeNull();
      expect(later.sent).toEqual([]);
    },
  );

  it('starts a worker that imports the runner, then gives it the run with its time limit', async () => {
    const page = await connected();
    page.request(RUN);
    expect(FakeWorker.made).toHaveLength(1);
    const [worker] = FakeWorker.made;
    await settle();
    expect(workerSources[0]).toMatch(/^import\("http:\/\/[^"]+\/runner\.mjs"\)/);
    expect(worker?.posted).toEqual([]);

    worker?.say({ type: 'started' });
    await settle();
    expect(worker?.posted).toEqual([
      { type: 'run', id: 'run-1', language: 'python', code: 'print(1)', files: [], runMs: 30_000 },
    ]);

    // What the worker says about the run goes to the page unchanged.
    worker?.say({ type: 'loading', id: 'run-1', language: 'python' });
    worker?.say({ type: 'running', id: 'run-1' });
    worker?.say({ type: 'output', id: 'run-1', chunks: [{ stream: 'stdout', text: '1\n' }] });
    const done = { type: 'done', id: 'run-1', outcome: 'ok', ms: 3, truncated: false } as const;
    worker?.say(done);
    expect(page.sent.slice(1)).toEqual([
      { type: 'loading', id: 'run-1', language: 'python' },
      { type: 'running', id: 'run-1' },
      { type: 'output', id: 'run-1', chunks: [{ stream: 'stdout', text: '1\n' }] },
      done,
    ]);
    // Kept for the next run: Python loads once.
    expect(worker?.terminated).toBe(false);
    vi.advanceTimersByTime(SANDBOX_LIMITS.loadMs * 2);
    expect(page.sent).toHaveLength(5);

    page.request({ ...RUN, id: 'run-2' });
    await settle();
    expect(FakeWorker.made).toHaveLength(1);
    expect(worker?.posted).toHaveLength(2);
  });

  it('ignores what the worker says about another run', async () => {
    const page = await connected();
    page.request(RUN);
    const [worker] = FakeWorker.made;
    worker?.say({ type: 'started' });
    await settle();
    worker?.say({ type: 'output', id: 'run-0', chunks: [{ stream: 'stdout', text: 'old' }] });
    expect(page.sent).toEqual([{ type: 'ready' }]);
  });

  it('ends a run that outlives its time, worker and all', async () => {
    const page = await connected();
    page.request(RUN);
    const [worker] = FakeWorker.made;
    worker?.say({ type: 'started' });
    await settle();
    worker?.say({ type: 'running', id: 'run-1' });

    vi.advanceTimersByTime(SANDBOX_LIMITS.runMs);
    expect(worker?.terminated).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(worker?.terminated).toBe(true);
    expect(page.sent.at(-1)).toEqual({
      type: 'done',
      id: 'run-1',
      outcome: 'timeout',
      ms: 0,
      truncated: false,
    });

    // The next run gets a new worker.
    page.request({ ...RUN, id: 'run-2' });
    expect(FakeWorker.made).toHaveLength(2);
  });

  it('gives a runtime its own time to load, and then the run its time', async () => {
    const page = await connected();
    page.request(RUN);
    const [worker] = FakeWorker.made;
    worker?.say({ type: 'started' });
    await settle();
    worker?.say({ type: 'loading', id: 'run-1', language: 'python' });
    vi.advanceTimersByTime(SANDBOX_LIMITS.loadMs - 1);
    worker?.say({ type: 'running', id: 'run-1' });
    vi.advanceTimersByTime(SANDBOX_LIMITS.runMs);
    expect(worker?.terminated).toBe(false);

    page.request({ ...RUN, id: 'run-2' });
    const [, second] = FakeWorker.made;
    second?.say({ type: 'started' });
    await settle();
    second?.say({ type: 'loading', id: 'run-2', language: 'python' });
    vi.advanceTimersByTime(SANDBOX_LIMITS.loadMs);
    expect(second?.terminated).toBe(true);
    expect(page.sent.at(-1)).toMatchObject({
      id: 'run-2',
      outcome: 'failed',
      error: 'The runtime took too long to load.',
    });
  });

  it('ends a worker that never starts', async () => {
    const page = await connected();
    page.request(RUN);
    vi.advanceTimersByTime(SANDBOX_LIMITS.loadMs);
    expect(FakeWorker.made[0]?.terminated).toBe(true);
    expect(page.sent.at(-1)).toMatchObject({
      outcome: 'failed',
      error: 'The sandbox took too long to start.',
    });
  });

  it('stops a run at once, and a new run ends the last', async () => {
    const page = await connected();
    page.request(RUN);
    const [first] = FakeWorker.made;
    first?.say({ type: 'started' });
    await settle();
    page.request({ type: 'stop', id: 'run-1' });
    expect(first?.terminated).toBe(true);
    expect(page.sent.at(-1)).toMatchObject({ id: 'run-1', outcome: 'stopped' });
    // A stop for a run that has ended changes nothing.
    page.request({ type: 'stop', id: 'run-1' });
    expect(page.sent).toHaveLength(2);

    page.request({ ...RUN, id: 'run-2' });
    const [, second] = FakeWorker.made;
    page.request({ ...RUN, id: 'run-3' });
    expect(second?.terminated).toBe(true);
    expect(page.sent.at(-1)).toMatchObject({ id: 'run-2', outcome: 'stopped' });
    // run-3 waits for its own worker; run-2's never gets it.
    const [, , third] = FakeWorker.made;
    third?.say({ type: 'started' });
    await settle();
    expect(third?.posted).toEqual([expect.objectContaining({ id: 'run-3' })]);
    expect(second?.posted).toEqual([]);
  });

  it('never gives a new worker the code of a run that ended before it began', async () => {
    const page = await connected();
    page.request(RUN);
    const [first] = FakeWorker.made;
    first?.say({ type: 'started' });
    await settle();
    first?.say({ type: 'done', id: 'run-1', outcome: 'ok', ms: 1, truncated: false });

    // Two runs at once on the ready worker: the second ends the first before it is handed over.
    page.request({ ...RUN, id: 'run-2', code: 'print(2)' });
    page.request({ ...RUN, id: 'run-3', code: 'print(3)' });
    const [, second] = FakeWorker.made;
    second?.say({ type: 'started' });
    await settle();
    expect(first?.posted).toEqual([expect.objectContaining({ id: 'run-1' })]);
    expect(second?.posted).toEqual([expect.objectContaining({ id: 'run-3', code: 'print(3)' })]);
  });

  it('stops only the run a stop names', async () => {
    const page = await connected();
    page.request(RUN);
    const [worker] = FakeWorker.made;
    worker?.say({ type: 'started' });
    await settle();
    worker?.say({ type: 'running', id: 'run-1' });
    page.request({ type: 'stop', id: 'run-0' });
    expect(worker?.terminated).toBe(false);
    expect(page.sent).toEqual([{ type: 'ready' }, { type: 'running', id: 'run-1' }]);
  });

  it('says why when the runner can’t load or the worker dies', async () => {
    const page = await connected();
    page.request(RUN);
    FakeWorker.made[0]?.say({ type: 'load-failed', error: 'TypeError: Failed to fetch' });
    await settle();
    expect(page.sent.at(-1)).toMatchObject({
      id: 'run-1',
      outcome: 'failed',
      error: 'TypeError: Failed to fetch',
    });

    page.request({ ...RUN, id: 'run-2' });
    const [, second] = FakeWorker.made;
    second?.say({ type: 'started' });
    await settle();
    second?.crash('Out of memory');
    expect(second?.terminated).toBe(true);
    expect(page.sent.at(-1)).toMatchObject({
      id: 'run-2',
      outcome: 'failed',
      error: 'The sandbox stopped unexpectedly.',
    });
  });
});
