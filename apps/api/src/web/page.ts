import {
  checkWebAddress,
  isWebPageError,
  PAGE_ELEMENTS,
  PAGE_LIMITS,
  pageTextBuilder,
  preparePage,
  textPage,
  WebPageError,
  type ExtractedPage,
  type PageTextBuilder,
  type WebPage,
} from '@nexus/core';
import { USER_AGENT } from './http';

/** Statuses that send the reader elsewhere: the new address is checked before it is fetched. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,text/markdown;q=0.8';

/**
 * An `HTMLRewriter` that tells `builder` about the page as it streams past. Each element gets one
 * handler and so one end: the rewriter keeps only the last end handler set on an element.
 */
function watch(builder: PageTextBuilder): HTMLRewriter {
  return new HTMLRewriter()
    .on(PAGE_ELEMENTS, {
      element(element) {
        const end = builder.open(element.tagName, (name) => element.getAttribute(name));
        if (end === undefined) return;
        try {
          element.onEndTag(end);
        } catch {
          // No end tag (`<svg/>`): it ends where it starts.
          end();
        }
      },
    })
    .onDocument({
      text(chunk) {
        builder.text(chunk.text);
      },
    });
}

/** `address`, when the Worker may fetch it (core web/address.ts); a `blocked` error if not. */
function allowed(address: string): URL {
  const check = checkWebAddress(address);
  if (!check.ok) {
    throw new WebPageError('blocked', `the address was refused (${check.reason})`, {
      refusal: check.reason,
    });
  }
  return check.url;
}

/** Where a redirect points, read against the address that sent it. */
function resolved(location: string, base: URL): string {
  try {
    return new URL(location, base).href;
  } catch {
    // Not an address: allowed() refuses it.
    return location;
  }
}

/** A body the reader won't use, released. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Already gone.
  }
}

/** A fetched body as bytes; the Workers types leave its chunks untyped. */
function bodyOf(response: Response): ReadableStream<Uint8Array> | null {
  return response.body as ReadableStream<Uint8Array> | null;
}

/** Bytes of a page handed to the rewriter at a time: reading can stop between them. */
const PIECE_BYTES = 16_384;

/**
 * `body` in pieces of at most PIECE_BYTES, each read only when the rewriter asks for it. It ends
 * after `maxBytes` (`onCut` hears when there was more), or as soon as `stop()` says so; the rest
 * is never fetched.
 */
function inPieces(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  options: { readonly onCut: () => void; readonly stop: () => boolean },
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let rest: Uint8Array = new Uint8Array(0);
  let seen = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (options.stop()) {
          controller.close();
          await reader.cancel();
          return;
        }
        if (rest.byteLength === 0) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          rest = value;
        }
        if (seen >= maxBytes) {
          options.onCut();
          controller.close();
          await reader.cancel();
          return;
        }
        const piece = rest.subarray(0, Math.min(PIECE_BYTES, maxBytes - seen));
        rest = rest.subarray(piece.byteLength);
        seen += piece.byteLength;
        controller.enqueue(piece);
      },
      async cancel(reason) {
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * An HTML page's text, read as it streams. The rewriter is fed the page until the builder is
 * full, and what it writes out is drained at once and dropped: read piece by piece, its
 * thousands of tiny pieces would cost as much as the reading itself.
 */
async function readHtml(response: Response): Promise<ExtractedPage> {
  const builder = pageTextBuilder();
  const body = bodyOf(response);
  if (!body) return builder.finish();
  let truncated = false;
  const input = inPieces(body, PAGE_LIMITS.maxBytes, {
    onCut: () => {
      truncated = true;
    },
    stop: () => builder.full,
  });
  await watch(builder)
    .transform(
      new Response(input, {
        headers: { 'content-type': response.headers.get('content-type') ?? 'text/html' },
      }),
    )
    .arrayBuffer();
  return builder.finish(truncated);
}

/** The text of a plain-text or Markdown page, at most PAGE_LIMITS.maxBytes of it. */
async function readText(response: Response, markdown: boolean): Promise<ExtractedPage> {
  const body = bodyOf(response);
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  if (body) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = PAGE_LIMITS.maxBytes - total;
      chunks.push(value.byteLength > room ? value.subarray(0, room) : value);
      total += Math.min(value.byteLength, room);
      if (total >= PAGE_LIMITS.maxBytes) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return textPage(decoderFor(response).decode(bytes), { markdown, truncated });
}

/** A decoder for the page's declared character set; UTF-8 when it names none the Worker knows. */
function decoderFor(response: Response): TextDecoder {
  const charset = /charset=["']?([\w.:-]+)/i.exec(response.headers.get('content-type') ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8');
  } catch {
    return new TextDecoder('utf-8');
  }
}

/** What kind of page a response holds, by its declared type; undefined when unreadable. */
function kindOf(response: Response): 'html' | 'text' | 'markdown' | undefined {
  const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (type === 'text/plain') return 'text';
  if (type === 'text/markdown' || type === 'text/x-markdown') return 'markdown';
  return undefined;
}

export interface ReadPageOptions {
  readonly signal: AbortSignal;
  /** One page's time, redirects included. */
  readonly timeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  /** Where each request goes: the network, unless tests serve their own pages (scripted.ts). */
  readonly fetcher?: typeof fetch | undefined;
  /** Told of each request as it is made, redirects included, whether or not it succeeds. */
  readonly onRequest?: (() => void) | undefined;
}

export interface PageRead {
  readonly page: WebPage;
  /** Requests made, redirects included: each is one of the request's 50 subrequests. */
  readonly requests: number;
}

/**
 * Reads one public web page (SECURITY §7): every address, the first and each a redirect names,
 * is checked before it is fetched; at most PAGE_LIMITS.maxRedirects redirects; HTML, plain text
 * or Markdown only; at most PAGE_LIMITS.maxBytes read, in PAGE_LIMITS.timeoutMs. No cookies or
 * keys are sent. Rejects with a WebPageError.
 */
export async function readWebPage(address: string, options: ReadPageOptions): Promise<PageRead> {
  const now = options.now ?? Date.now;
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? PAGE_LIMITS.timeoutMs;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([options.signal, timeout]);
  let url = allowed(address);
  let requests = 0;
  try {
    for (let redirects = 0; ; redirects += 1) {
      requests += 1;
      options.onRequest?.();
      const response = await fetcher(url.href, {
        redirect: 'manual',
        signal,
        headers: { 'user-agent': USER_AGENT, accept: ACCEPT },
      });
      const { status } = response;
      if (REDIRECTS.has(status)) {
        await discard(response);
        const location = response.headers.get('location')?.trim() ?? '';
        if (location === '') {
          throw new WebPageError('status', `redirected nowhere (${String(status)})`, { status });
        }
        if (redirects >= PAGE_LIMITS.maxRedirects) {
          const limit = String(PAGE_LIMITS.maxRedirects);
          throw new WebPageError('redirects', `more than ${limit} redirects`);
        }
        url = allowed(resolved(location, url));
        continue;
      }
      if (!response.ok) {
        await discard(response);
        throw new WebPageError('status', `the site answered ${String(status)}`, { status });
      }
      const kind = kindOf(response);
      if (kind === undefined) {
        await discard(response);
        throw new WebPageError('unsupported', 'not HTML, plain text or Markdown');
      }
      const extracted =
        kind === 'html' ? await readHtml(response) : await readText(response, kind === 'markdown');
      const page = preparePage(url.href, extracted, now());
      if (page.passages.length === 0) throw new WebPageError('empty', 'no readable text');
      return { page, requests };
    }
  } catch (error) {
    if (isWebPageError(error)) throw error;
    if (options.signal.aborted) {
      throw new WebPageError('cancelled', 'the read was stopped', { cause: error });
    }
    if (timeout.aborted) {
      throw new WebPageError('timeout', `no page in ${String(timeoutMs)} ms`, { cause: error });
    }
    throw new WebPageError('unavailable', 'the connection failed', { cause: error });
  }
}
