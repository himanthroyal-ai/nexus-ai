import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { WARM_UP_MS, warmUp } from './helpers/worker';

interface Operation {
  security?: Record<string, string[]>[];
}

interface OpenApiDocument {
  openapi: string;
  info: { title: string };
  paths: Record<string, Record<string, Operation>>;
  components: { securitySchemes?: Record<string, { type: string; scheme: string }> };
}

const ORIGIN = 'https://nexus.example';
/** Routes anyone may call. Every other documented route must demand a token. */
const PUBLIC_ROUTES = new Set(['GET /api/v1/health']);

async function fetchDocument(): Promise<OpenApiDocument> {
  const response = await exports.default.fetch(`${ORIGIN}/api/v1/openapi.json`);
  expect(response.status).toBe(200);
  return response.json<OpenApiDocument>();
}

function operations(doc: OpenApiDocument): { key: string; path: string; method: string }[] {
  return Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({
      key: `${method.toUpperCase()} ${path}`,
      path,
      method: method.toUpperCase(),
    })),
  );
}

beforeAll(warmUp, WARM_UP_MS);

describe('GET /api/v1/openapi.json', () => {
  it('publishes an OpenAPI 3.1 document of the API', async () => {
    const doc = await fetchDocument();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title).toBe('NEXUS AI API');
    expect(doc.components.securitySchemes?.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
    expect(operations(doc).map((operation) => operation.key)).toEqual(
      expect.arrayContaining([
        'GET /api/v1/health',
        'GET /api/v1/me',
        'DELETE /api/v1/me',
        'GET /api/v1/me/export',
        'POST /api/v1/me/onboarding',
        'PATCH /api/v1/me/preferences',
        'PATCH /api/v1/me/profile',
        'GET /api/v1/me/sessions',
        'GET /api/v1/me/usage',
        'GET /api/v1/me/usage/history',
        'GET /api/v1/models',
        'GET /api/v1/memories',
        'DELETE /api/v1/memories',
        'PATCH /api/v1/memories/{id}',
        'DELETE /api/v1/memories/{id}',
        'GET /api/v1/conversations',
        'POST /api/v1/conversations',
        'GET /api/v1/conversations/search',
        'GET /api/v1/conversations/{id}',
        'PATCH /api/v1/conversations/{id}',
        'DELETE /api/v1/conversations/{id}',
        'GET /api/v1/projects',
        'POST /api/v1/projects',
        'PATCH /api/v1/projects/{id}',
        'DELETE /api/v1/projects/{id}',
        'GET /api/v1/admin',
        'POST /api/v1/admin/model-switches',
        'GET /api/v1/conversations/{id}/messages',
        'POST /api/v1/conversations/{id}/messages',
        'POST /api/v1/conversations/{id}/messages/{messageId}/regenerate',
        'POST /api/v1/conversations/{id}/stop',
        'POST /api/v1/conversations/{id}/runs/{runId}',
        'GET /api/v1/documents',
        'POST /api/v1/documents',
        'PATCH /api/v1/documents/{id}',
        'DELETE /api/v1/documents/{id}',
        'POST /api/v1/documents/{id}/chunks',
        'POST /api/v1/documents/{id}/complete',
        'GET /api/v1/documents/{id}/file',
        'GET /api/v1/knowledge-bases',
        'POST /api/v1/knowledge-bases',
        'PATCH /api/v1/knowledge-bases/{id}',
        'DELETE /api/v1/knowledge-bases/{id}',
        'PUT /api/v1/knowledge-bases/{id}/documents/{documentId}',
        'DELETE /api/v1/knowledge-bases/{id}/documents/{documentId}',
      ]),
    );
  });

  it('documents a bearer token on every route that is not public', async () => {
    const doc = await fetchDocument();
    for (const { key, path, method } of operations(doc)) {
      if (PUBLIC_ROUTES.has(key)) continue;
      expect(doc.paths[path]?.[method.toLowerCase()]?.security, key).toEqual([{ bearerAuth: [] }]);
    }
  });
});

describe('secure by default', () => {
  it('refuses every documented non-public route without a token', async () => {
    const doc = await fetchDocument();
    const guarded = operations(doc).filter(({ key }) => !PUBLIC_ROUTES.has(key));
    expect(guarded.length).toBeGreaterThan(0);

    for (const { key, path, method } of guarded) {
      const url = ORIGIN + path.replace(/\{\w+\}/g, '11111111-1111-4111-8111-111111111111');
      const response = await exports.default.fetch(url, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
      });
      expect(response.status, key).toBe(401);
    }
  });
});
