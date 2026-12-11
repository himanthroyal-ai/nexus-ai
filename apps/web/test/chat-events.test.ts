import { encodeSseEvent, SSE_HEARTBEAT, type StreamEvent } from '@nexus/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readTurnEvents } from '@/lib/chat/events';

const encoder = new TextEncoder();

const meta: StreamEvent = {
  type: 'meta',
  conversationId: 'c1',
  userMessageId: 'u1',
  assistantMessageId: 'a1',
  model: { id: 'groq:openai/gpt-oss-120b', provider: 'groq' },
  traceId: 't1',
};
const delta = (text: string): StreamEvent => ({ type: 'delta', text });
const done: StreamEvent = { type: 'done', status: 'complete' };

/** A response body this test writes to, as the server would. */
function serverStream() {
  const cancel = vi.fn();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel,
  });
  return {
    stream,
    /** Called when the reader closes the stream: the server then stops the answer. */
    cancel,
    send(chunk: string | Uint8Array) {
      controller?.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
    },
    end() {
      controller?.close();
    },
  };
}

function read(stream: ReadableStream<Uint8Array>, idleMs?: number) {
  const events: StreamEvent[] = [];
  const end = readTurnEvents(
    stream,
    (event) => {
      events.push(event);
    },
    idleMs,
  );
  return { end, events };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('readTurnEvents', () => {
  it('reads the events in order, whatever the chunking, and closes the stream after done', async () => {
    const server = serverStream();
    const wire = [meta, delta('Hel'), delta('lo'), done].map(encodeSseEvent).join('');
    for (const chunk of wire.match(/[\s\S]{1,7}/g) ?? []) server.send(chunk);

    const { end, events } = read(server.stream);

    await expect(end).resolves.toBe('done');
    expect(events).toEqual([meta, delta('Hel'), delta('lo'), done]);
    expect(server.cancel).toHaveBeenCalledOnce();
  });

  it('decodes characters whose bytes arrive in different chunks', async () => {
    const server = serverStream();
    const bytes = encoder.encode(encodeSseEvent(delta('héllo 👋 ✓')) + encodeSseEvent(done));
    for (let i = 0; i < bytes.length; i += 1) server.send(bytes.slice(i, i + 1));

    const { end, events } = read(server.stream);

    await expect(end).resolves.toBe('done');
    expect(events).toEqual([delta('héllo 👋 ✓'), done]);
  });

  it('skips heartbeats, events it does not know and events that break the contract', async () => {
    const server = serverStream();
    server.send(SSE_HEARTBEAT);
    server.send(encodeSseEvent(meta));
    server.send('event: sparkle\ndata: {"type":"sparkle"}\n\n');
    server.send('event: delta\ndata: not json\n\n');
    server.send('event: delta\ndata: {"type":"title","title":"Wrong name"}\n\n');
    server.send(encodeSseEvent(delta('ok')));
    server.send(encodeSseEvent(done));

    const { end, events } = read(server.stream);

    await expect(end).resolves.toBe('done');
    expect(events).toEqual([meta, delta('ok'), done]);
  });

  it('ignores anything after done', async () => {
    const server = serverStream();
    server.send(encodeSseEvent(done) + encodeSseEvent(delta('late')));

    const { end, events } = read(server.stream);

    await expect(end).resolves.toBe('done');
    expect(events).toEqual([done]);
  });

  it('reports a stream that ends without done as cut', async () => {
    const server = serverStream();
    server.send(encodeSseEvent(meta) + encodeSseEvent(delta('partial')));
    server.end();

    const { end, events } = read(server.stream);

    await expect(end).resolves.toBe('cut');
    expect(events).toEqual([meta, delta('partial')]);
  });

  it('reports a stream that fails as cut', async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(encoder.encode(encodeSseEvent(meta)));
        else controller.error(new TypeError('network error'));
      },
    });

    const { end, events } = read(stream);

    await expect(end).resolves.toBe('cut');
    expect(events).toEqual([meta]);
  });

  it('gives up on a stream that stays silent, and closes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = serverStream();
    server.send(encodeSseEvent(meta));
    const { end } = read(server.stream, 1_000);
    let settled = false;
    void end.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(end).resolves.toBe('cut');
    expect(server.cancel).toHaveBeenCalledOnce();
  });

  it('keeps waiting while heartbeats arrive', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = serverStream();
    const { end } = read(server.stream, 1_000);

    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(900);
      server.send(SSE_HEARTBEAT);
    }
    server.send(encodeSseEvent(done));

    await expect(end).resolves.toBe('done');
  });
});
