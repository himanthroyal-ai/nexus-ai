import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

interface OpenApiDocument {
  openapi: string;
  info: { title: string };
  paths: Record<string, Record<string, unknown>>;
}

describe('GET /api/v1/openapi.json', () => {
  it('publishes an OpenAPI 3.1 document that includes the health route', async () => {
    const response = await exports.default.fetch('https://nexus.example/api/v1/openapi.json');
    expect(response.status).toBe(200);

    const doc = await response.json<OpenApiDocument>();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title).toBe('NEXUS AI API');
    expect(doc.paths['/api/v1/health']).toHaveProperty('get');
  });
});
