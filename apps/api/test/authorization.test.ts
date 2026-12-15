import { ErrorEnvelopeSchema } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { SignJWT, UnsecuredJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import {
  createTestKeys,
  interceptFetch,
  ISSUER,
  signToken,
  unexpected,
  USER_ID,
  type TestKeys,
} from './helpers/auth';

/*
 * Authorization on every route (Phase 10, task 2), from the router's own list of routes, so a
 * route added later is covered without a test of its own. auth.test.ts checks each kind of
 * refused token on one route; this checks every kind on every route, admin routes against a
 * signed-in member, and that no route takes a user id from the request.
 */

const ORIGIN = 'https://nexus.example';
/** Routes anyone may call. */
const PUBLIC_ROUTES = new Set(['GET /api/v1/health', 'GET /api/v1/openapi.json']);
/** Some id for each path parameter: the checks under test run before any lookup. */
const SOME_ID = '33333333-3333-4333-8333-333333333333';

interface Route {
  key: string;
  method: string;
  /** In OpenAPI's form: /api/v1/conversations/{id}. */
  path: string;
}

interface SchemaObject {
  $ref?: string;
  properties?: Record<string, SchemaObject>;
  items?: SchemaObject;
  allOf?: SchemaObject[];
  anyOf?: SchemaObject[];
  oneOf?: SchemaObject[];
  additionalProperties?: SchemaObject | boolean;
}

interface Operation {
  parameters?: { name: string; in: string }[];
  requestBody?: { content: Record<string, { schema?: SchemaObject }> };
}

interface OpenApiDocument {
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, SchemaObject> };
}

let keys: TestKeys;
beforeAll(async () => {
  keys = await createTestKeys();
});

const app = () => createApp({ auth: { keySet: () => keys.keySet } });

/** Every route the router serves, middleware left out, in OpenAPI's form. */
function servedRoutes(): Route[] {
  const seen = new Map<string, Route>();
  for (const { method, path } of app().routes) {
    if (method === 'ALL') continue;
    const openApiPath = path.replace(/:(\w+)/g, '{$1}');
    const key = `${method} ${openApiPath}`;
    seen.set(key, { key, method, path: openApiPath });
  }
  return [...seen.values()].sort((a, b) => a.key.localeCompare(b.key));
}

const guardedRoutes = () => servedRoutes().filter(({ key }) => !PUBLIC_ROUTES.has(key));

async function openApiDocument(): Promise<OpenApiDocument> {
  const response = await app().request(`${ORIGIN}/api/v1/openapi.json`, {}, env);
  expect(response.status).toBe(200);
  return response.json<OpenApiDocument>();
}

/** Calls a route with an authorization header (or none) and a body it may not even read. */
function call(route: Route, authorization: string | undefined): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorization !== undefined) headers.authorization = authorization;
  const hasBody = route.method !== 'GET' && route.method !== 'DELETE';
  return Promise.resolve(
    app().request(
      ORIGIN + route.path.replace(/\{\w+\}/g, SOME_ID),
      { method: route.method, headers, body: hasBody ? '{}' : undefined },
      env,
    ),
  );
}

describe('the route list', () => {
  it('has the routes this file is about, so a broken list fails rather than passes', () => {
    const keysServed = servedRoutes().map(({ key }) => key);
    expect(keysServed.length).toBeGreaterThanOrEqual(54);
    expect(keysServed).toEqual(
      expect.arrayContaining([
        'GET /api/v1/me',
        'DELETE /api/v1/me',
        'GET /api/v1/admin',
        'POST /api/v1/admin/model-switches',
        'POST /api/v1/conversations/{id}/messages',
        'PUT /api/v1/knowledge-bases/{id}/documents/{documentId}',
        'POST /api/v1/transcriptions',
      ]),
    );
  });

  it('documents every route it serves: none is hidden from the OpenAPI document', async () => {
    const doc = await openApiDocument();
    const documented = new Set(
      Object.entries(doc.paths).flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
      ),
    );
    const hidden = servedRoutes()
      .map(({ key }) => key)
      .filter((key) => key !== 'GET /api/v1/openapi.json' && !documented.has(key));
    expect(hidden).toEqual([]);
  });
});

describe('every route refuses a request that is not signed in properly', () => {
  const now = () => Math.floor(Date.now() / 1000);
  const refused: [string, () => Promise<string | undefined>][] = [
    ['no authorization header', () => Promise.resolve(undefined)],
    ['an empty header', () => Promise.resolve('')],
    ['another scheme', async () => `Basic ${await signToken(keys)}`],
    ['a lower-case scheme', async () => `bearer ${await signToken(keys)}`],
    ['something that is not a token', () => Promise.resolve('Bearer abc')],
    ['a token with something after it', async () => `Bearer ${await signToken(keys)} x`],
    [
      'an unsigned token (alg: none)',
      () =>
        Promise.resolve(
          `Bearer ${new UnsecuredJWT({ role: 'authenticated', mfa_enrolled: false })
            .setSubject(USER_ID)
            .setIssuer(ISSUER)
            .setAudience('authenticated')
            .setExpirationTime('1h')
            .encode()}`,
        ),
    ],
    [
      'an HS256 token (algorithm confusion)',
      async () =>
        `Bearer ${await new SignJWT({ role: 'authenticated', mfa_enrolled: false })
          .setProtectedHeader({ alg: 'HS256', kid: 'test-key' })
          .setSubject(USER_ID)
          .setIssuer(ISSUER)
          .setAudience('authenticated')
          .setExpirationTime('1h')
          .sign(new TextEncoder().encode('a-guessable-shared-secret'))}`,
    ],
    ['an expired token', async () => `Bearer ${await signToken(keys, { expiresAt: now() - 60 })}`],
    [
      'a token that never expires',
      async () =>
        `Bearer ${await new SignJWT({ role: 'authenticated', mfa_enrolled: false })
          .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
          .setSubject(USER_ID)
          .setIssuer(ISSUER)
          .setAudience('authenticated')
          .sign(keys.privateKey)}`,
    ],
    [
      'a token not valid yet',
      async () => `Bearer ${await signToken(keys, { claims: { nbf: now() + 3600 } })}`,
    ],
    ['a forged token', async () => `Bearer ${await signToken(keys, { key: keys.strangerKey })}`],
    ['an unknown key id', async () => `Bearer ${await signToken(keys, { kid: 'other-key' })}`],
    [
      "another project's token",
      async () => `Bearer ${await signToken(keys, { issuer: 'https://evil.supabase.co/auth/v1' })}`,
    ],
    [
      'a token for another audience',
      async () => `Bearer ${await signToken(keys, { audience: 'service' })}`,
    ],
    ['the anon role', async () => `Bearer ${await signToken(keys, { claims: { role: 'anon' } })}`],
    [
      'the service_role role',
      async () => `Bearer ${await signToken(keys, { claims: { role: 'service_role' } })}`,
    ],
    [
      'an anonymous user',
      async () => `Bearer ${await signToken(keys, { claims: { is_anonymous: true } })}`,
    ],
    [
      'a subject that is not a user id',
      async () => `Bearer ${await signToken(keys, { sub: 'x' })}`,
    ],
  ];

  for (const [name, authorization] of refused) {
    it(`401 for ${name}, on every route, before anything is looked up`, async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const requests = interceptFetch(unexpected);
      const header = await authorization();
      const wrong: string[] = [];
      for (const route of guardedRoutes()) {
        const response = await call(route, header);
        const body = ErrorEnvelopeSchema.safeParse(await response.json());
        if (response.status !== 401 || body.data?.error.code !== 'unauthorized') {
          wrong.push(`${route.key}: ${String(response.status)}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(requests, 'nothing reaches the database or a provider').toHaveLength(0);
    });
  }

  it('403 on every route for a token still waiting for its second factor', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    const token = await signToken(keys, { claims: { mfa_enrolled: true, aal: 'aal1' } });
    const wrong: string[] = [];
    for (const route of guardedRoutes()) {
      const response = await call(route, `Bearer ${token}`);
      const body = ErrorEnvelopeSchema.safeParse(await response.json());
      if (response.status !== 403 || body.data?.error.code !== 'second_factor_required') {
        wrong.push(`${route.key}: ${String(response.status)}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('503 on every route when tokens lack our Auth hook claim, so two-factor is never skipped', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    const token = await signToken(keys, { claims: { mfa_enrolled: undefined } });
    const wrong: string[] = [];
    for (const route of guardedRoutes()) {
      const response = await call(route, `Bearer ${token}`);
      if (response.status !== 503) wrong.push(`${route.key}: ${String(response.status)}`);
    }
    expect(wrong).toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe('administrator routes', () => {
  const adminRoutes = () => guardedRoutes().filter(({ path }) => path.startsWith('/api/v1/admin'));

  it('are there to test', () => {
    expect(adminRoutes().length).toBeGreaterThanOrEqual(2);
  });

  for (const [name, claims] of [
    ['a member', {}],
    [
      'a member who set role: admin in their own user_metadata',
      { user_metadata: { role: 'admin' } },
    ],
    ['a member whose token says role: admin outside app_metadata', { role_name: 'admin' }],
    ['a member with role: Admin, in another case', { app_metadata: { role: 'Admin' } }],
    ['a member with roles: [admin]', { app_metadata: { roles: ['admin'] } }],
  ] as const) {
    it(`refuse ${name}, before anything is looked up`, async () => {
      const requests = interceptFetch(unexpected);
      const token = await signToken(keys, { claims });
      for (const route of adminRoutes()) {
        const response = await call(route, `Bearer ${token}`);
        expect(response.status, route.key).toBe(403);
        const body = ErrorEnvelopeSchema.parse(await response.json());
        expect(body.error.code, route.key).toBe('forbidden');
      }
      expect(requests).toHaveLength(0);
    });
  }
});

describe('who a request is for', () => {
  // A route that took a user id from the request could be pointed at someone else's data; the
  // caller is always the verified token's subject (SECURITY §2).
  const NAMES_A_USER = /^(user|owner|actor|account|member|profile)[_-]?id$|^sub$|^uid$/i;

  function propertyNames(
    schema: SchemaObject | undefined,
    doc: OpenApiDocument,
    seen = new Set<string>(),
  ): string[] {
    if (schema === undefined) return [];
    if (schema.$ref !== undefined) {
      if (seen.has(schema.$ref)) return [];
      seen.add(schema.$ref);
      const name = schema.$ref.replace('#/components/schemas/', '');
      return propertyNames(doc.components?.schemas?.[name], doc, seen);
    }
    const nested = [
      ...Object.values(schema.properties ?? {}),
      ...(schema.items ? [schema.items] : []),
      ...(schema.allOf ?? []),
      ...(schema.anyOf ?? []),
      ...(schema.oneOf ?? []),
      ...(typeof schema.additionalProperties === 'object' ? [schema.additionalProperties] : []),
    ];
    return [
      ...Object.keys(schema.properties ?? {}),
      ...nested.flatMap((child) => propertyNames(child, doc, seen)),
    ];
  }

  it('no route takes a user id: not in its path, its query or its body', async () => {
    const doc = await openApiDocument();
    const inputs: string[] = [];
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        const names = [
          ...(operation.parameters ?? []).map((parameter) => parameter.name),
          ...Object.values(operation.requestBody?.content ?? {}).flatMap((content) =>
            propertyNames(content.schema, doc),
          ),
        ];
        inputs.push(...names.map((name) => `${method.toUpperCase()} ${path} ${name}`));
      }
    }
    // The check reads real inputs: ids of the caller's own things are there.
    expect(inputs).toEqual(
      expect.arrayContaining([
        'PATCH /api/v1/conversations/{id} id',
        'POST /api/v1/conversations/{id}/messages content',
      ]),
    );
    expect(inputs.filter((input) => NAMES_A_USER.test(input.split(' ')[2] ?? ''))).toEqual([]);
  });
});
