import { createSseParser, parseStreamEvent, type StreamEvent } from '@nexus/shared';
import type { TestUser } from './supabase';

/** One event of an answer stream, and when it arrived. */
export interface Arrival {
  readonly event: StreamEvent;
  /** Milliseconds after the request was sent. */
  readonly at: number;
}

/**
 * POSTs `body` to `pathname` as `user` and reads the answer stream as it arrives, with the app's
 * own parser. (A browser test only sees the stream once it has ended.) Fails unless the API
 * answered with a stream.
 */
export async function postStream(
  origin: string,
  user: TestUser,
  pathname: string,
  body?: unknown,
): Promise<Arrival[]> {
  const sentAt = performance.now();
  const response = await fetch(`${origin}${pathname}`, {
    method: 'POST',
    headers: {
      authorization: user.bearer,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  if (response.status !== 200 || response.body === null) {
    throw new Error(`${pathname} answered ${String(response.status)}: ${await response.text()}`);
  }

  const arrivals: Arrival[] = [];
  const parser = createSseParser((message) => {
    arrivals.push({ event: parseStreamEvent(message), at: performance.now() - sentAt });
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode());
  return arrivals;
}

/** Sends a message and reads its answer stream. */
export function send(
  origin: string,
  user: TestUser,
  conversationId: string,
  content: string,
): Promise<Arrival[]> {
  return postStream(origin, user, `/api/v1/conversations/${conversationId}/messages`, {
    content,
    parentId: null,
  });
}

/** The events of one type, in the order they arrived. */
export function only<T extends StreamEvent['type']>(arrivals: readonly Arrival[], type: T) {
  return arrivals
    .map(({ event }) => event)
    .filter((event): event is Extract<StreamEvent, { type: T }> => event.type === type);
}

/** The answer's text as the app shows it: pieces add on, a revision replaces what came before. */
export function answerText(arrivals: readonly Arrival[]): string {
  let text = '';
  for (const { event } of arrivals) {
    if (event.type === 'delta') text += event.text;
    else if (event.type === 'revised') text = event.content;
  }
  return text;
}
