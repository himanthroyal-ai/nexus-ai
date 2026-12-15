import { ErrorEnvelopeSchema, SPEECH_PROBLEMS, type ErrorCode } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, MAX_BODY_BYTES } from '../src/app';
import * as logs from '../src/log';
import { UNSTORABLE_TEXT, unstorablePath } from '../src/middleware/storable-text';
import {
  createTestKeys,
  interceptFetch,
  signToken,
  unexpected,
  type TestKeys,
} from './helpers/auth';

/*
 * Requests no client of ours sends (Phase 10, task 4), on every route, from the OpenAPI
 * document, so a route added later is covered without a test of its own. Each is refused with
 * the error envelope and a 4xx, before the database or any provider hears of it: no request
 * leaves the Worker, and nothing is logged as our fault.
 */

const ORIGIN = 'https://nexus.example';
const SOME_ID = '33333333-3333-4333-8333-333333333333';

interface Operation {
  parameters?: { name: string; in: string }[];
  requestBody?: { content: Record<string, unknown> };
}

interface OpenApiDocument {
  paths: Record<string, Record<string, Operation>>;
}

interface Route {
  key: string;
  method: string;
  path: string;
  takesJson: boolean;
}

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  // An admin, so that admin routes read the body too rather than refusing the caller first.
  token = `Bearer ${await signToken(keys, { claims: { app_metadata: { role: 'admin' } } })}`;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const app = () => createApp({ auth: { keySet: () => keys.keySet } });

async function routes(): Promise<Route[]> {
  const response = await app().request(`${ORIGIN}/api/v1/openapi.json`, {}, env);
  const doc = await response.json<OpenApiDocument>();
  return Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      key: `${method.toUpperCase()} ${path}`,
      method: method.toUpperCase(),
      path,
      takesJson: operation.requestBody?.content['application/json'] !== undefined,
    })),
  );
}

interface Sent {
  readonly type?: string;
  readonly body?: BodyInit;
  /** Path parameters' value; SOME_ID by default. */
  readonly id?: string;
}

/**
 * Sends `sent` to `route` and checks what every refusal shares: the envelope, nothing asked of
 * the database or a provider, and no error logged. Returns the status, code and message.
 */
async function refusal(
  route: Route,
  sent: Sent,
): Promise<{ status: number; code: ErrorCode; message: string }> {
  const requests = interceptFetch(unexpected);
  const logged = vi.spyOn(logs, 'log');
  const headers: Record<string, string> = { authorization: token };
  if (sent.type !== undefined) headers['content-type'] = sent.type;
  const response = await app().request(
    ORIGIN + route.path.replace(/\{\w+\}/g, sent.id ?? SOME_ID),
    { method: route.method, headers, body: sent.body },
    env,
  );
  const envelope = ErrorEnvelopeSchema.safeParse(await response.json());
  expect(envelope.success, route.key).toBe(true);
  expect(
    requests.map(({ url }) => url.href),
    route.key,
  ).toEqual([]);
  expect(
    logged.mock.calls.filter(([level]) => level === 'error'),
    route.key,
  ).toEqual([]);
  const error = envelope.data?.error;
  return {
    status: response.status,
    code: error?.code ?? 'internal',
    message: error?.message ?? '',
  };
}

describe('the routes under test', () => {
  it('include every route that takes JSON, so a broken list fails rather than passes', async () => {
    const json = (await routes()).filter(({ takesJson }) => takesJson).map(({ key }) => key);
    expect(json.length).toBeGreaterThanOrEqual(19);
    expect(json).toEqual(
      expect.arrayContaining([
        'POST /api/v1/conversations/{id}/messages',
        'POST /api/v1/conversations/{id}/messages/{messageId}/regenerate',
        'POST /api/v1/admin/model-switches',
        'POST /api/v1/documents/{id}/chunks',
        'DELETE /api/v1/me',
      ]),
    );
  });
});

describe('a route that takes JSON refuses a body sent as something else', () => {
  const others: [string, Sent][] = [
    ['plain text', { type: 'text/plain', body: '{}' }],
    ['a form', { type: 'application/x-www-form-urlencoded', body: 'title=x' }],
    ['a multipart form', { type: 'multipart/form-data; boundary=x', body: '--x--' }],
    ['XML', { type: 'application/xml', body: '<a/>' }],
    ['no type at all', { body: '{}' }],
  ];

  it.each(others)('%s: 415, saying to send JSON', async (_, sent) => {
    for (const route of (await routes()).filter(({ takesJson }) => takesJson)) {
      expect(await refusal(route, sent), route.key).toEqual({
        status: 415,
        code: 'unsupported_media_type',
        message: 'Send the request body as JSON, with a Content-Type that says so.',
      });
    }
  });
});

describe('a route that takes JSON refuses JSON it can’t use', () => {
  const deep = 100_000;
  const unusable: [string, BodyInit][] = [
    ['broken JSON', '{"title": '],
    ['an array', '[]'],
    ['null', 'null'],
    ['a string', '"x"'],
    ['a number', '1'],
    ['true', 'true'],
    ['nesting 100,000 deep', `${'['.repeat(deep)}${']'.repeat(deep)}`],
    ['bytes that are not UTF-8', new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x3a, 0x31, 0x7d])],
    ['an object of prototype keys', '{"__proto__": {"polluted": true}, "constructor": {}}'],
    ['a number too large to hold', '{"value": 1e999}'],
  ];

  it.each(unusable)('%s: 400', async (_, body) => {
    for (const route of (await routes()).filter(({ takesJson }) => takesJson)) {
      const { status, code } = await refusal(route, { type: 'application/json', body });
      expect({ status, code }, route.key).toEqual({ status: 400, code: 'bad_request' });
    }
    // Nothing reached the objects every other object inherits from.
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
});

describe('a body over the size limit', () => {
  const big = `{"title": "${'x'.repeat(MAX_BODY_BYTES)}"}`;

  it('is refused with 413 on every route that takes JSON, before it is read', async () => {
    for (const route of (await routes()).filter(({ takesJson }) => takesJson)) {
      const { status, code } = await refusal(route, { type: 'application/json', body: big });
      expect({ status, code }, route.key).toEqual({ status: 413, code: 'payload_too_large' });
    }
  });

  it('is refused when it is streamed without saying its length', async () => {
    for (const route of (await routes()).filter(({ takesJson }) => takesJson)) {
      const stream = new Blob([big]).stream();
      const { status, code } = await refusal(route, { type: 'application/json', body: stream });
      expect({ status, code }, route.key).toEqual({ status: 413, code: 'payload_too_large' });
    }
  });
});

describe('a path id that is not an id', () => {
  const ids = [
    'not-an-id',
    '..%2F..%2Fme',
    "1'%20OR%20'1'%3D'1",
    '%00',
    `${SOME_ID}%00`,
    SOME_ID.toUpperCase().replace('3', 'G'),
    'a'.repeat(5000),
  ];

  it.each(ids)('%s: 400 on every route that takes one', async (id) => {
    const withIds = (await routes()).filter(({ path }) => path.includes('{'));
    expect(withIds.length).toBeGreaterThanOrEqual(27);
    for (const route of withIds) {
      const body = route.takesJson ? '{}' : undefined;
      const type = route.takesJson ? 'application/json' : undefined;
      const { status, code } = await refusal(route, { id, body, type });
      expect({ status, code }, route.key).toEqual({ status: 400, code: 'bad_request' });
    }
  });
});

describe('a recording that is not audio', () => {
  const route: Route = {
    key: 'POST /api/v1/transcriptions',
    method: 'POST',
    path: '/api/v1/transcriptions',
    takesJson: false,
  };

  it.each([
    ['JSON', { type: 'application/json', body: '{}' }],
    ['plain text', { type: 'text/plain', body: 'hello' }],
    ['no type at all', { body: new Uint8Array(64) }],
  ] satisfies [string, Sent][])('%s: 400, in the recording’s own words', async (_, sent) => {
    expect(await refusal(route, sent)).toEqual({
      status: 400,
      code: 'bad_request',
      message: SPEECH_PROBLEMS.unsupported_type,
    });
  });
});

describe('text the database can’t hold', () => {
  const message = (path: string) => `Invalid request. ${path}: ${UNSTORABLE_TEXT}`;
  // JSON as a client spells it: escapes, which JSON.parse turns into the characters.
  const unstorable: [string, string, string][] = [
    ['a zero byte', '{"title": "a\\u0000b"}', 'title'],
    ['half of a surrogate pair', '{"title": "a\\ud800b"}', 'title'],
    ['the other half', '{"title": "\\uDC00"}', 'title'],
    ['a zero byte in a key', '{"ti\\u0000tle": "x"}', 'ti\u0000tle'],
    [
      'deep in an array',
      '{"chunks": [{"content": "ok"}, {"content": "a\\u0000"}]}',
      'chunks.1.content',
    ],
  ];

  it.each(unstorable)(
    '%s: 400 on every route that takes JSON, naming the field',
    async (_, body, path) => {
      for (const route of (await routes()).filter(({ takesJson }) => takesJson)) {
        expect(await refusal(route, { type: 'application/json', body }), route.key).toEqual({
          status: 400,
          code: 'bad_request',
          message: message(path),
        });
      }
    },
  );

  it.each([
    ['a zero byte', 'q=a%00b', 'q'],
    ['a zero byte in a name', 'a%00=1', 'a\u0000'],
    // A value the router can't decode stays as it was sent; the second value of the name counts.
    ['a zero byte after an undecodable value', 'q=a%ED%A0%80b&q=%00', 'q'],
  ])('%s in the query: 400 on every route, naming it', async (_, query, name) => {
    for (const route of await routes()) {
      const body = route.takesJson ? '{}' : undefined;
      const type = route.takesJson ? 'application/json' : undefined;
      const answer = await refusal({ ...route, path: `${route.path}?${query}` }, { body, type });
      expect(answer, route.key).toEqual({
        status: 400,
        code: 'bad_request',
        message: message(name),
      });
    }
  });

  it('lets a character outside the first plane through, spelled as its two halves', async () => {
    expect(unstorablePath(JSON.parse('{"name": "\\ud83d\\ude00 and \\u00e9"}'))).toBeUndefined();
    expect(unstorablePath({ name: '😀', list: ['é', { deep: 'ok' }] })).toBeUndefined();
    // On a route, such a body reaches the route's own checks, which name what is wrong.
    const route: Route = {
      key: 'POST /api/v1/projects',
      method: 'POST',
      path: '/api/v1/projects',
      takesJson: true,
    };
    const refused = await refusal(route, {
      type: 'application/json',
      body: '{"title": "\\ud83d\\ude00"}',
    });
    expect(refused.status).toBe(400);
    expect(refused.message).not.toContain(UNSTORABLE_TEXT);
  });

  it('walks nesting deeper than the call stack, without recursion', () => {
    let deep: unknown = 'a\u0000';
    for (let level = 0; level < 100_000; level += 1) deep = [deep];
    expect(unstorablePath(deep)).toBe(Array<string>(100_000).fill('0').join('.'));
  });
});
