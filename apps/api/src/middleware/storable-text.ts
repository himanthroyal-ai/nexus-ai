import { AppError } from '@nexus/core';
import type { MiddlewareHandler } from 'hono';
import { errorResponse } from '../errors';
import type { AppEnv } from '../types';

/**
 * Text the database can't hold, refused in every query string and JSON body before a route
 * reads it (Phase 10, task 4): a zero byte, which Postgres text can't store, and half of a
 * surrogate pair, which is no character at all and which the Data API refuses as invalid JSON.
 * Either would otherwise reach the database and fail there as a server error. Checked here,
 * every field of every route is covered, keys included, and so is a route added later.
 */

/**
 * A zero byte, or a surrogate on its own. With the `u` flag a surrogate pair is one code point
 * past U+FFFF, so only a lone surrogate falls in this range.
 */
// eslint-disable-next-line no-control-regex -- the zero byte is what this looks for.
const UNSTORABLE = /[\u0000\uD800-\uDFFF]/u;

/** The most of a field's path an answer names: nesting can make it as long as the body. */
const MAX_PATH_CHARS = 100;

/** What the person is told, after the field's path. */
export const UNSTORABLE_TEXT =
  'Remove the zero byte or broken character from this text, then try again.';

function isJson(type: string | undefined): boolean {
  const base = (type ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return base === 'application/json' || base.endsWith('+json');
}

/**
 * The path of a string, value or key, in `value` that holds unstorable text, or undefined.
 * Walked with a stack, not recursion, so deep nesting can't exhaust the call stack.
 */
export function unstorablePath(value: unknown): string | undefined {
  const pending: [unknown, string][] = [[value, '']];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [item, path] = next;
    if (typeof item === 'string') {
      if (UNSTORABLE.test(item)) return path;
    } else if (Array.isArray(item)) {
      item.forEach((child, index) =>
        pending.push([child, path ? `${path}.${String(index)}` : String(index)]),
      );
    } else if (item !== null && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        const childPath = path ? `${path}.${key}` : key;
        if (UNSTORABLE.test(key)) return childPath;
        pending.push([child, childPath]);
      }
    }
  }
  return undefined;
}

/** The path of unstorable text in a JSON body, or undefined (also for a body that isn't JSON). */
function bodyPath(text: string): string | undefined {
  // Spelled out as JSON escapes, or sent as the character itself (a zero byte; a lone
  // surrogate can't be sent as UTF-8, whose decoder turns it into U+FFFD).
  // eslint-disable-next-line no-control-regex -- the zero byte is what this looks for.
  if (!/\\u|\u0000/u.test(text)) return undefined;
  try {
    return unstorablePath(JSON.parse(text));
  } catch {
    // Not JSON: the route's own validation refuses it in its words.
    return undefined;
  }
}

/**
 * Refuses a request whose query string, or JSON body, holds unstorable text, with 400 naming
 * the field. The body is read once: Hono keeps the text, and the route's validator parses it
 * from there. A query value the router can't decode (`%FF`) stays as it was sent, which is
 * storable.
 */
export function storableText(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let path = unstorablePath(c.req.queries());
    // A query value's path ends with its place among the values of that name: `q.0`.
    if (path !== undefined) path = path.replace(/\.\d+$/u, '');
    else if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (isJson(c.req.header('content-type'))) path = bodyPath(await c.req.text());
    }
    if (path === undefined) {
      await next();
      return;
    }
    const shown = path.length > MAX_PATH_CHARS ? `${path.slice(0, MAX_PATH_CHARS - 1)}…` : path;
    return errorResponse(
      c,
      new AppError('bad_request', `Invalid request. ${shown || 'request'}: ${UNSTORABLE_TEXT}`),
    );
  };
}
