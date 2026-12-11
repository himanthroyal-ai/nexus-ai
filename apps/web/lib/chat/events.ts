import { createSseParser, parseStreamEvent, type StreamEvent } from '@nexus/shared';

/** How a turn's stream ended: with its `done` event, or cut off before it. */
export type StreamEnd = 'done' | 'cut';

/** The server sends a heartbeat every 15 s: three missed ones mean the connection is gone. */
export const STREAM_IDLE_MS = 45_000;

/**
 * Reads a turn's server-sent events in order (ARCHITECTURE §6). Resolves 'done' after the
 * `done` event, and 'cut' when the stream ended, failed or went silent without it: the answer
 * is then incomplete. Events this client doesn't know are skipped, so the server can add new
 * ones without breaking it.
 */
export async function readTurnEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: StreamEvent) => void,
  idleMs = STREAM_IDLE_MS,
): Promise<StreamEnd> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // An object, not a `let`: the parser's callback sets it while the loop below reads it.
  const seen = { done: false };
  const parser = createSseParser((message) => {
    if (seen.done) return;
    let event: StreamEvent;
    try {
      event = parseStreamEvent(message);
    } catch {
      return;
    }
    onEvent(event);
    if (event.type === 'done') seen.done = true;
  });

  try {
    while (!seen.done) {
      const chunk = await readWithin(reader, idleMs);
      if (chunk === 'idle' || chunk.done) break;
      parser.push(decoder.decode(chunk.value, { stream: true }));
    }
  } catch {
    // A network failure or an abort: the stream is cut.
  } finally {
    // Closing the stream early tells the server to stop the answer and save what it wrote.
    reader.cancel().catch(() => undefined);
  }
  return seen.done ? 'done' : 'cut';
}

async function readWithin<T>(
  reader: ReadableStreamDefaultReader<T>,
  ms: number,
): Promise<ReadableStreamReadResult<T> | 'idle'> {
  let stopTimer = (): void => undefined;
  const idle = new Promise<'idle'>((resolve) => {
    const timer = setTimeout(() => {
      resolve('idle');
    }, ms);
    stopTimer = () => {
      clearTimeout(timer);
    };
  });
  try {
    return await Promise.race([reader.read(), idle]);
  } finally {
    stopTimer();
  }
}
