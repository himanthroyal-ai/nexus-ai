import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * How long a request waited on the database and on Durable Objects, for its `request` log
 * line (Phase 12). Deployed, the Worker runs near the person and the database in Singapore,
 * so the number of calls made one after another is most of a request's time. Only counts and
 * milliseconds are kept: never what was asked or answered.
 */
export interface Waits {
  /** Calls to the database's Data API, and the time spent waiting on them, added up. */
  readonly db: Tally;
  /** Calls to a Durable Object (the turn runner, the model coordinator). */
  readonly objects: Tally;
  /** Fetches of the project's public signing keys (the JWKS), which jose caches per isolate. */
  readonly keys: Tally;
}

interface Tally {
  calls: number;
  ms: number;
}

const current = new AsyncLocalStorage<Waits>();

/** Runs a request's work, counting its waits in `waits`. */
export function countingWaits<T>(waits: Waits, work: () => T): T {
  return current.run(waits, work);
}

export function noWaits(): Waits {
  return { db: { calls: 0, ms: 0 }, objects: { calls: 0, ms: 0 }, keys: { calls: 0, ms: 0 } };
}

/**
 * Awaits `call`, counting it against the request it belongs to, if any. Calls made in
 * parallel each count their own time, so `ms` can exceed the request's duration.
 */
export async function timed<T>(kind: keyof Waits, call: () => Promise<T>): Promise<T> {
  const waits = current.getStore();
  if (!waits) return call();
  // Workers advance the clock only during I/O, which is exactly the wait measured here.
  const startedAt = Date.now();
  try {
    return await call();
  } finally {
    waits[kind].calls += 1;
    waits[kind].ms += Date.now() - startedAt;
  }
}

/** `fetch`, counted as a database call. Reads the global each time, so tests can replace it. */
export const dbFetch: typeof fetch = (input, init) => timed('db', () => fetch(input, init));

/**
 * A Durable Object's stub whose calls are counted. Only named methods are wrapped: a stub's
 * symbol-keyed members (such as its disposer) keep their own behaviour.
 */
export function countedStub<T extends object>(stub: T): T {
  return new Proxy(stub, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof property !== 'string' || typeof value !== 'function') return value;
      return (...args: unknown[]) =>
        timed('objects', () => Promise.resolve(Reflect.apply(value, target, args) as unknown));
    },
  });
}
