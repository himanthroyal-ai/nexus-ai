// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeSandbox, runCode, SANDBOX_PATH } from '@/lib/sandbox/client';
import type { SandboxEvent, SandboxRequest } from '@/lib/sandbox/protocol';

/**
 * The page's side of the sandbox, with the frame faked: what it listens to, and what it sends.
 * The real frame is checked end to end in e2e/code.spec.ts.
 */

interface FakeFrame {
  readonly element: HTMLIFrameElement;
  readonly window: { postMessage: ReturnType<typeof vi.fn> };
}

let frames: FakeFrame[] = [];

beforeEach(() => {
  frames = [];
  const append = document.body.append.bind(document.body);
  vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
    for (const node of nodes) {
      if (node instanceof HTMLIFrameElement) {
        const fake = { postMessage: vi.fn() };
        Object.defineProperty(node, 'contentWindow', { value: fake });
        frames.push({ element: node, window: fake });
        // Not added to the page: happy-dom would try to load it.
        continue;
      }
      append(node);
    }
  });
});

afterEach(() => {
  closeSandbox();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const frame = () => {
  const found = frames.at(-1);
  if (!found) throw new Error('no frame');
  return found;
};

function say(data: unknown, from: { source: unknown; origin: string }) {
  window.dispatchEvent(
    new MessageEvent('message', {
      data,
      origin: from.origin,
      source: from.source as MessageEventSource,
    }),
  );
}

/** Answers the page's "connect" with a port of the frame's own, as host.ts does. */
function answer(port: MessagePort, onRequest: (request: SandboxRequest) => SandboxEvent[]) {
  port.onmessage = ({ data }: MessageEvent<SandboxRequest>) => {
    for (const event of onRequest(data)) port.postMessage(event);
  };
  port.postMessage({ type: 'ready' } satisfies SandboxEvent);
}

const connectPort = (fake: FakeFrame) => {
  const call = fake.window.postMessage.mock.calls[0] as [unknown, string, MessagePort[]];
  const [message, target, transfer] = call;
  expect(message).toEqual({ type: 'connect' });
  expect(target).toBe('*');
  const [port] = transfer;
  if (!port) throw new Error('no port given');
  return port;
};

describe('the code sandbox, from the page', () => {
  it('opens a scripts-only frame and runs code through the port it hands over', async () => {
    const outputs: unknown[] = [];
    const running = runCode(
      { language: 'python', code: 'print(1)' },
      { onOutput: (chunks) => outputs.push(...chunks) },
    );
    await vi.waitFor(() => {
      expect(frames).toHaveLength(1);
    });
    const { element, window: inner } = frame();
    expect(element.getAttribute('sandbox')).toBe('allow-scripts');
    expect(element.getAttribute('src')).toBe(SANDBOX_PATH);

    say({ type: 'sandbox-loaded' }, { source: inner, origin: 'null' });
    answer(connectPort(frame()), (request) => {
      if (request.type !== 'run') return [];
      expect(request).toMatchObject({ language: 'python', code: 'print(1)', files: [] });
      return [
        { type: 'running', id: request.id },
        { type: 'output', id: request.id, chunks: [{ stream: 'stdout', text: '1\n' }] },
        { type: 'done', id: request.id, outcome: 'ok', ms: 4, truncated: false },
      ];
    });
    await expect(running).resolves.toEqual({ outcome: 'ok', ms: 4, truncated: false });
    expect(outputs).toEqual([{ stream: 'stdout', text: '1\n' }]);
  });

  it.each([
    ['another window', { source: window, origin: 'null' }],
    ['the frame, from a real origin', { source: 'frame', origin: 'https://evil.example' }],
  ])('doesn’t listen to %s', async (_, from) => {
    vi.useFakeTimers();
    const running = runCode({ language: 'javascript', code: '1' });
    await vi.waitFor(() => {
      expect(frames).toHaveLength(1);
    });
    const source = from.source === 'frame' ? frame().window : from.source;
    say({ type: 'sandbox-loaded' }, { source, origin: from.origin });
    expect(frame().window.postMessage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(20_000);
    await expect(running).resolves.toMatchObject({
      outcome: 'failed',
      error: 'The code sandbox didn’t start. Reload the page and try again.',
    });
  });

  it('asks the frame to stop when the run is stopped', async () => {
    const abort = new AbortController();
    const running = runCode({ language: 'python', code: 'while True: pass' }, {}, abort.signal);
    await vi.waitFor(() => {
      expect(frames).toHaveLength(1);
    });
    say({ type: 'sandbox-loaded' }, { source: frame().window, origin: 'null' });
    const requests: SandboxRequest[] = [];
    answer(connectPort(frame()), (request) => {
      requests.push(request);
      if (request.type === 'run') {
        queueMicrotask(() => {
          abort.abort();
        });
        return [{ type: 'running', id: request.id }];
      }
      return [{ type: 'done', id: request.id, outcome: 'stopped', ms: 2, truncated: false }];
    });
    await expect(running).resolves.toEqual({ outcome: 'stopped', ms: 2, truncated: false });
    expect(requests.map((request) => request.type)).toEqual(['run', 'stop']);
  });

  it('refuses code that is too long, without opening the frame', async () => {
    await expect(runCode({ language: 'python', code: 'x'.repeat(100_001) })).resolves.toEqual({
      outcome: 'failed',
      error: 'This code is too long to run here.',
      ms: 0,
      truncated: false,
    });
    expect(frames).toHaveLength(0);
  });
});
