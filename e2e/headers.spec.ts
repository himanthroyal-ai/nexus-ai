import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test as base, expect, type APIResponse } from '@playwright/test';
import { TERMS_VERSION } from '@nexus/shared';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  localSupabase,
  type TestUser,
} from './support/supabase';

/*
 * Headers as the Worker serves them (Phase 10, task 5): every file of the build, every page's
 * own script policy, and every API route, refusals and streamed answers included. The policies'
 * own construction is unit-tested (apps/web/test/csp.test.ts, apps/api/test/health.test.ts);
 * this checks what a browser actually receives, so a file or route added later is covered.
 */

const test = base.extend<{ user: TestUser }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  user: async ({}, use) => {
    const user = await createTestUser('headers');
    await completeOnboarding(user, TERMS_VERSION);
    await use(user);
    await deleteTestUser(user);
  },
});

// eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Headers: one browser is enough.');
});

const OUT = path.resolve(import.meta.dirname, '../apps/web/out');

/** Every file of the build, as served paths ("/chat.html"), but the hosting's own settings. */
function builtFiles(): string[] {
  return readdirSync(OUT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(OUT, path.join(entry.parentPath, entry.name)))
    .map((file) => `/${file.replaceAll('\\', '/')}`)
    .filter((file) => file !== '/_headers')
    .sort();
}

/** What every page and file gets (apps/web/public/_headers). */
const SITE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

/** What may frame what: nothing may frame the site, and only the site its code sandbox. */
const NOT_FRAMED = {
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
};

/** What every API response gets (apps/api/src/middleware/security-headers.ts). */
const API_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

/** The type each kind of file is served as: never one a browser would run as a page. */
const TYPES: Record<string, RegExp> = {
  '.html': /^text\/html/u,
  '.js': /^(text|application)\/javascript/u,
  '.mjs': /^(text|application)\/javascript/u,
  '.css': /^text\/css/u,
  '.txt': /^text\/plain/u,
  '.json': /^application\/json/u,
  '.svg': /^image\/svg\+xml/u,
  '.woff2': /^font\/woff2/u,
  '.wasm': /^application\/wasm/u,
  '.zip': /^application\/zip/u,
  '.bcmap': /^application\/octet-stream$/u,
  // pdf.js's character maps and their LICENSE, given a type in _headers.
  '': /^application\/octet-stream$/u,
};

function expectHeaders(response: APIResponse, expected: Record<string, string>, what: string) {
  const headers = response.headers();
  for (const [name, value] of Object.entries(expected)) {
    expect.soft(headers[name], `${what}: ${name}`).toBe(value);
  }
}

test.describe('every file of the build', () => {
  test('is served with the site’s headers, its own type, and no way to be framed', async ({
    request,
  }) => {
    test.setTimeout(240_000);
    const files = builtFiles();
    expect(files.length).toBeGreaterThan(250);
    const pages = files.filter((file) => file.endsWith('.html'));
    const problems: string[] = [];
    const want = (file: string, name: string, actual: string | undefined, expected: unknown) => {
      const ok =
        expected instanceof RegExp
          ? actual !== undefined && expected.test(actual)
          : actual === expected;
      if (!ok) problems.push(`${file} ${name}: ${actual ?? '(none)'}`);
    };
    for (const file of files.filter((name) => !name.endsWith('.html'))) {
      const response = await request.get(file, { maxRedirects: 0 });
      const headers = response.headers();
      want(file, 'status', String(response.status()), '200');
      for (const [name, value] of Object.entries(SITE_HEADERS))
        want(file, name, headers[name], value);
      want(
        file,
        'content-type',
        headers['content-type'],
        TYPES[path.extname(file)] ?? 'a known type',
      );

      if (file.startsWith('/sandbox/')) {
        // Framed by the site's own pages only, with a policy of its own (SECURITY §7).
        want(file, 'x-frame-options', headers['x-frame-options'], undefined);
        want(
          file,
          'content-security-policy',
          headers['content-security-policy'],
          "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; " +
            "connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
        );
      } else if (/\/turbopack-worker-[^/]+\.js$/u.test(file)) {
        // A worker takes its policy from its own script: scripts and requests from the site.
        want(file, 'x-frame-options', headers['x-frame-options'], 'DENY');
        want(
          file,
          'content-security-policy',
          headers['content-security-policy'],
          "frame-ancestors 'none', default-src 'none'; script-src 'self'; connect-src 'self'",
        );
      } else {
        for (const [name, value] of Object.entries(NOT_FRAMED))
          want(file, name, headers[name], value);
      }
      if (file.startsWith('/_next/static/')) {
        want(
          file,
          'cache-control',
          headers['cache-control'],
          'public, max-age=31536000, immutable',
        );
      }
    }
    expect(problems).toEqual([]);
    expect(pages.length).toBeGreaterThanOrEqual(14);
  });

  test('does not include the hosting’s settings, source code or git’s files', async ({
    request,
  }) => {
    expect((await request.get('/_headers')).status()).toBe(404);
    expect(builtFiles().filter((file) => /\.(ts|tsx|map)$/u.test(file))).toEqual([]);
    // OWASP ASVS V13.4.1: no source control metadata (Phase 10).
    expect(builtFiles().filter((file) => /(^|\/)\.(git|svn|hg)(\/|$)/u.test(file))).toEqual([]);
    for (const path of ['/.git/HEAD', '/.git/config', '/.gitignore']) {
      expect((await request.get(path)).status(), path).toBe(404);
    }
  });
});

/** A page's address, from its file: "/chat.html" is served at "/chat". */
const routeOf = (file: string) => (file === '/index.html' ? '/' : file.replace(/\.html$/u, ''));

/** The script hashes a page's inline scripts need, computed here as a browser would. */
function inlineHashes(html: string): Set<string> {
  const hashes = new Set<string>();
  for (const match of html.matchAll(
    /<script\b(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/giu,
  )) {
    const text = (match[1] ?? '').replace(/\r\n?/gu, '\n');
    if (text.length > 0) {
      hashes.add(`'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`);
    }
  }
  return hashes;
}

/** A policy's directives, by name. */
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(';')
      .map((directive) => directive.trim().split(/\s+/u))
      .filter((parts) => parts[0])
      .map(([name = '', ...sources]) => [name, sources]),
  );
}

test.describe('every page', () => {
  test('has a script policy before its first script, allowing exactly its own', async ({
    request,
  }) => {
    test.setTimeout(120_000);
    const { url: supabase } = localSupabase();
    const pages = builtFiles().filter(
      (file) => file.endsWith('.html') && !file.startsWith('/sandbox/'),
    );
    const shared = new Set<string>();
    for (const file of pages) {
      const notFound = file === '/404.html' || file === '/_not-found.html';
      const response = await request.get(notFound ? '/no-such-page' : routeOf(file));
      expect(response.status(), file).toBe(notFound ? 404 : 200);
      expectHeaders(response, { ...SITE_HEADERS, ...NOT_FRAMED }, file);
      expect(response.headers()['content-type'], file).toMatch(/^text\/html/u);
      const html = await response.text();
      // The served page is the built one.
      if (!notFound) expect(html, file).toBe(readFileSync(path.join(OUT, file), 'utf8'));

      const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"\/>/u.exec(html);
      expect(meta, `${file}: a policy`).not.toBeNull();
      if (!meta) continue;
      const firstScript = html.search(/<script\b/iu);
      expect(meta.index, `${file}: the policy comes before any script`).toBeLessThan(
        firstScript === -1 ? Number.POSITIVE_INFINITY : firstScript,
      );
      const policy = directives(meta[1]?.replaceAll('&amp;', '&') ?? '');
      const scripts = policy.get('script-src') ?? [];
      const hashes = scripts.filter((source) => source.startsWith("'sha256-"));
      expect(new Set(hashes), `${file}: hashes for exactly its inline scripts`).toEqual(
        inlineHashes(html),
      );
      expect(
        scripts.filter((source) => !source.startsWith("'sha256-")),
        file,
      ).toEqual(["'self'", 'https://challenges.cloudflare.com']);
      // Apart from its hashes, every page has the same policy: the app moves between pages
      // without reloading, so the first page's policy is the one in force.
      policy.set(
        'script-src',
        scripts.filter((source) => !hashes.includes(source)),
      );
      shared.add(JSON.stringify([...policy]));
    }
    expect(shared.size, 'one policy for every page, but for its hashes').toBe(1);
    const policy = new Map(JSON.parse([...shared][0] ?? '[]') as [string, string[]][]);
    expect(Object.fromEntries(policy)).toEqual({
      'default-src': ["'self'"],
      'script-src': ["'self'", 'https://challenges.cloudflare.com'],
      'style-src': ["'self'", "'unsafe-inline'"],
      'img-src': [
        "'self'",
        'data:',
        'blob:',
        'https://avatars.githubusercontent.com',
        'https://lh3.googleusercontent.com',
      ],
      'font-src': ["'self'"],
      'connect-src': [
        "'self'",
        `${supabase}/auth/v1/`,
        `${supabase}/storage/v1/object/upload/sign/`,
        `${supabase}/storage/v1/object/sign/`,
      ],
      'frame-src': ["'self'", 'https://challenges.cloudflare.com'],
      'worker-src': ["'self'", 'blob:'],
      'manifest-src': ["'self'"],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'self'"],
    });
  });
});

interface OpenApiDocument {
  paths: Record<string, Record<string, { requestBody?: unknown }>>;
}

const SOME_ID = '33333333-3333-4333-8333-333333333333';
const PUBLIC = new Set(['GET /api/v1/health', 'GET /api/v1/openapi.json']);

test.describe('every API response', () => {
  test('carries the API’s headers, refusals included, and lets no other site read it', async ({
    request,
  }) => {
    test.setTimeout(120_000);
    const doc = (await (await request.get('/api/v1/openapi.json')).json()) as OpenApiDocument;
    const routes = Object.entries(doc.paths).flatMap(([route, methods]) =>
      Object.keys(methods).map((method) => ({ method: method.toUpperCase(), route })),
    );
    // The document lists every route but itself.
    expect(routes.length).toBeGreaterThanOrEqual(53);
    const evil = { origin: 'https://evil.example' };
    for (const { method, route } of routes) {
      const key = `${method} ${route}`;
      const response = await request.fetch(route.replace(/\{\w+\}/gu, SOME_ID), {
        method,
        headers: { ...evil, 'content-type': 'application/json' },
        data: method === 'GET' || method === 'DELETE' ? undefined : '{}',
      });
      expect(response.status(), key).toBe(PUBLIC.has(key) ? 200 : 401);
      expectHeaders(response, { ...API_HEADERS, 'cache-control': 'no-store' }, key);
      expect.soft(response.headers()['access-control-allow-origin'], key).toBeUndefined();
      expect.soft(response.headers()['x-powered-by'], key).toBeUndefined();
    }

    // A preflight from another site is not answered with permission.
    const preflight = await request.fetch('/api/v1/me', {
      method: 'OPTIONS',
      headers: { ...evil, 'access-control-request-method': 'DELETE' },
    });
    expect(preflight.headers()['access-control-allow-origin']).toBeUndefined();
    expect(preflight.headers()['access-control-allow-methods']).toBeUndefined();

    // Errors of every kind: no route, a body too large, a body not sent as JSON.
    const errors: [string, Promise<APIResponse>, number][] = [
      ['no such route', request.get('/api/v1/no-such-route'), 404],
      [
        'a body too large',
        request.post('/api/v1/projects', {
          headers: { 'content-type': 'application/json' },
          data: `{"name": "${'x'.repeat(300_000)}"}`,
        }),
        413,
      ],
    ];
    for (const [what, sent, status] of errors) {
      const response = await sent;
      expect(response.status(), what).toBe(status);
      expectHeaders(response, { ...API_HEADERS, 'cache-control': 'no-store' }, what);
    }
  });

  test('signed in: data, an answer streamed as it is written, and a refusal', async ({
    request,
    user,
  }) => {
    const auth = { authorization: user.bearer };
    const me = await request.get('/api/v1/me', { headers: auth });
    expect(me.status()).toBe(200);
    expectHeaders(me, { ...API_HEADERS, 'cache-control': 'no-store' }, 'GET /me');

    const conversation = await request.post('/api/v1/conversations', { headers: auth, data: {} });
    const { id } = (await conversation.json()) as { id: string };
    const answer = await request.post(`/api/v1/conversations/${id}/messages`, {
      headers: auth,
      data: { content: 'Hello there', parentId: null },
    });
    expect(answer.status()).toBe(200);
    expect(answer.headers()['content-type']).toMatch(/^text\/event-stream/u);
    expectHeaders(answer, API_HEADERS, 'the answer stream');
    expect(answer.headers()['cache-control']).toMatch(/no-store|no-cache/u);

    const refused = await request.post(`/api/v1/conversations/${id}/messages`, {
      headers: { ...auth, 'content-type': 'text/plain' },
      data: '{}',
    });
    expect(refused.status()).toBe(415);
    expectHeaders(refused, { ...API_HEADERS, 'cache-control': 'no-store' }, 'a 415');
  });
});
