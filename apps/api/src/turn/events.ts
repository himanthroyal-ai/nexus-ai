import { encodeSseEvent, SSE_HEARTBEAT, type StreamEvent } from '@nexus/shared';

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
} as const;

const HEARTBEAT_MS = 15_000;

/** Where a turn writes its events. */
export interface EventSink {
  /** Writes the events in one write. Does nothing once the stream has ended. */
  send(...events: StreamEvent[]): void;
  /** Ends the stream. */
  close(): void;
  /** False once the client stopped reading, or after close(). */
  readonly open: boolean;
}

/**
 * The server-sent event stream of one turn (ARCHITECTURE §6). A comment line every 15 seconds
 * keeps an idle connection open. `onCancel` runs when the client stops reading: that is how a
 * closed tab or a Stop click reaches the turn.
 */
export function eventStream(
  onCancel: () => void,
  heartbeatMs = HEARTBEAT_MS,
): { body: ReadableStream<Uint8Array>; sink: EventSink } {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let open = true;

  const shut = (): void => {
    open = false;
    clearInterval(heartbeat);
  };
  const write = (text: string): void => {
    if (!open || !controller) return;
    try {
      controller.enqueue(encoder.encode(text));
    } catch {
      shut();
    }
  };
  const heartbeat = setInterval(() => {
    write(SSE_HEARTBEAT);
  }, heartbeatMs);

  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
    },
    cancel() {
      shut();
      onCancel();
    },
  });

  return {
    body,
    sink: {
      get open() {
        return open;
      },
      send(...events) {
        if (events.length > 0) write(events.map(encodeSseEvent).join(''));
      },
      close() {
        if (!open) return;
        shut();
        try {
          controller?.close();
        } catch {
          // Already closed by the client.
        }
      },
    },
  };
}
