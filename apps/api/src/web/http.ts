import { WebSearchError } from '@nexus/core';
import type { z } from 'zod';

/** The live site, which a site owner can visit to see who is asking. */
export const PUBLIC_SITE = 'https://nexus-ai.nexus-ai-assistant.workers.dev';

/**
 * How the Worker names itself to the web. Wikimedia asks every client for a descriptive name and
 * a way to reach its maker: here, the public address. It holds no personal or account details.
 */
export const USER_AGENT = `NEXUS-AI/1.0 (+${PUBLIC_SITE}; web search for a chat app)`;

/** The most a search provider's answer may hold: ten results with snippets are a few kilobytes. */
export const MAX_ANSWER_BYTES = 1_000_000;

/**
 * Sends a request for `provider`. A network failure is `unavailable`, and an abort `cancelled`
 * (the chain tells a time limit from the caller giving up). Redirects are never followed: the
 * APIs don't redirect, and a redirect could carry the key (`x-api-key`) to another host. A 3xx
 * answer counts as an outage.
 */
export async function send(
  provider: string,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: 'manual', signal });
  } catch (error) {
    if (signal.aborted) {
      throw new WebSearchError('cancelled', `${provider}: the request was aborted`, {
        cause: error,
      });
    }
    throw new WebSearchError('unavailable', `${provider}: the connection failed`, {
      cause: error,
    });
  }
}

/** The longest wait a provider's Retry-After is taken at: past a day, it is tried again. */
const MAX_RETRY_AFTER_MS = 86_400_000;

/** A Retry-After header in seconds, as milliseconds. */
function retryAfterMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(Math.ceil(seconds * 1000), MAX_RETRY_AFTER_MS)
    : undefined;
}

/**
 * The error for an answer that isn't 2xx. `exhausted` lists the statuses with which the provider
 * says this month's allowance is used up. The body is discarded unread: providers' messages are
 * for their own consoles.
 */
export async function statusError(
  provider: string,
  response: Response,
  exhausted: readonly number[] = [],
): Promise<WebSearchError> {
  const { status } = response;
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to release.
  }
  const say = (what: string) => `${provider}: ${what} (${String(status)})`;
  if (exhausted.includes(status)) {
    return new WebSearchError('exhausted', say('the monthly allowance is used up'), { status });
  }
  if (status === 429) {
    return new WebSearchError('rate_limited', say('too many requests'), {
      status,
      retryAfterMs: retryAfterMs(response),
    });
  }
  if (status === 401 || status === 403) {
    return new WebSearchError('unauthorized', say('the API key was refused'), { status });
  }
  if (status === 400 || status === 404 || status === 413 || status === 422) {
    return new WebSearchError('invalid_request', say('the request was refused'), { status });
  }
  if (status === 408) return new WebSearchError('timeout', say('no answer in time'), { status });
  return new WebSearchError('unavailable', say('the provider failed'), { status });
}

/**
 * A response body as text, or undefined once it passes `maxBytes`: the rest is never read.
 * A network failure while reading rejects, as fetch's own body readers do.
 */
export async function boundedText(
  response: Response,
  maxBytes: number,
): Promise<string | undefined> {
  const declared = Number(response.headers.get('content-length'));
  // A fetched body is bytes; the Workers types leave its chunks untyped.
  const body = response.body as ReadableStream<Uint8Array> | null;
  if (Number.isFinite(declared) && declared > maxBytes) {
    await body?.cancel();
    return undefined;
  }
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** A provider's JSON answer, read within MAX_ANSWER_BYTES and checked against `schema`. */
export async function readAnswer<T>(
  provider: string,
  response: Response,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  let text: string | undefined;
  try {
    text = await boundedText(response, MAX_ANSWER_BYTES);
  } catch (error) {
    if (signal.aborted) {
      throw new WebSearchError('cancelled', `${provider}: the request was aborted`, {
        cause: error,
      });
    }
    throw new WebSearchError('unavailable', `${provider}: the answer broke off`, { cause: error });
  }
  if (text === undefined) {
    throw new WebSearchError('bad_response', `${provider}: the answer was too large`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new WebSearchError('bad_response', `${provider}: the answer was not JSON`, {
      cause: error,
    });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new WebSearchError('bad_response', `${provider}: the answer had an unknown shape`);
  }
  return parsed.data;
}
