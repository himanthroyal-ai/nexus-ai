/**
 * W3C Trace Context (https://www.w3.org/TR/trace-context/) helpers.
 * Runtime-agnostic: uses only `globalThis.crypto.getRandomValues`, available in
 * Cloudflare Workers, browsers and Node.js.
 */

export interface TraceParent {
  version: string;
  traceId: string;
  parentId: string;
  flags: string;
}

interface RandomSource {
  getRandomValues<T extends Uint8Array>(array: T): T;
}

const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;
const ALL_ZEROS_RE = /^0+$/;

function randomSource(): RandomSource {
  return (globalThis as unknown as { crypto: RandomSource }).crypto;
}

function randomHex(byteLength: number): string {
  const bytes = randomSource().getRandomValues(new Uint8Array(byteLength));
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/**
 * Parses a `traceparent` header. Returns `null` for anything invalid so callers start a new trace.
 * Per spec: lowercase hex only, version `ff` is invalid, all-zero ids are invalid, and version
 * `00` must not carry extra fields (future versions may).
 */
export function parseTraceparent(header: string | null | undefined): TraceParent | null {
  if (!header) return null;
  const match = TRACEPARENT_RE.exec(header.trim());
  if (!match) return null;

  const [, version, traceId, parentId, flags, extra] = match;
  if (
    version === undefined ||
    traceId === undefined ||
    parentId === undefined ||
    flags === undefined
  ) {
    return null;
  }
  if (version === 'ff') return null;
  if (version === '00' && extra !== undefined) return null;
  if (ALL_ZEROS_RE.test(traceId) || ALL_ZEROS_RE.test(parentId)) return null;

  return { version, traceId, parentId, flags };
}

export function newTraceId(): string {
  let id = randomHex(16);
  while (ALL_ZEROS_RE.test(id)) id = randomHex(16);
  return id;
}

export function newSpanId(): string {
  let id = randomHex(8);
  while (ALL_ZEROS_RE.test(id)) id = randomHex(8);
  return id;
}

export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

/** Continues an incoming trace when valid, otherwise starts a new one; always mints our own span. */
export function continueTrace(incoming: string | null | undefined): {
  traceId: string;
  spanId: string;
  parentId: string | null;
} {
  const parent = parseTraceparent(incoming);
  return {
    traceId: parent?.traceId ?? newTraceId(),
    spanId: newSpanId(),
    parentId: parent?.parentId ?? null,
  };
}
