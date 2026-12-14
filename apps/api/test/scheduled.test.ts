import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { runScheduled, USAGE_ROLLUP_CRON } from '../src/scheduled';
import { interceptFetch, json, PROJECT_URL, unexpected } from './helpers/auth';

const ROLLUP_URL = `${PROJECT_URL}/rest/v1/rpc/rollup_usage`;
const PURGE_URL = `${PROJECT_URL}/rest/v1/rpc/purge_expired_memories`;
const CLEANUP_URL = `${PROJECT_URL}/rest/v1/rpc/document_cleanup`;
const IMAGE_CLEANUP_URL = `${PROJECT_URL}/rest/v1/rpc/attachment_cleanup`;
const AGENT_CLEANUP_URL = `${PROJECT_URL}/rest/v1/rpc/agent_cleanup`;
const REMOVE_URL = `${PROJECT_URL}/storage/v1/object/documents`;
const REMOVE_IMAGES_URL = `${PROJECT_URL}/storage/v1/object/attachments`;
const IMAGES_LEFT_BEHIND = [
  '11111111-1111-4111-8111-111111111111/00000000-0000-4000-8000-0000000000a1/image.jpg',
];
const LEFT_BEHIND = [
  '11111111-1111-4111-8111-111111111111/00000000-0000-4000-8000-0000000000d1/original.pdf',
  '11111111-1111-4111-8111-111111111111/00000000-0000-4000-8000-0000000000d2/original.txt',
];

const logged = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((call) => JSON.stringify(call[0]));

describe('scheduled jobs', () => {
  it('runs the hourly jobs as the server: usage, memories, uploads, pictures, agent runs', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) => {
      if (request.url.href === ROLLUP_URL) return json({ rows: 4, purged: 120 });
      if (request.url.href === PURGE_URL) return json(3);
      if (request.url.href === CLEANUP_URL) return json({ abandoned: 1, paths: LEFT_BEHIND });
      if (request.method === 'DELETE' && request.url.href === REMOVE_URL) return json([]);
      if (request.url.href === IMAGE_CLEANUP_URL) {
        return json({ abandoned: 2, paths: IMAGES_LEFT_BEHIND });
      }
      if (request.method === 'DELETE' && request.url.href === REMOVE_IMAGES_URL) return json([]);
      if (request.url.href === AGENT_CLEANUP_URL) return json({ ended: 2, deleted: 5 });
      return unexpected(request);
    });
    const ctx = createExecutionContext();
    worker.scheduled(
      createScheduledController({ cron: USAGE_ROLLUP_CRON, scheduledTime: Date.now() }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(requests.map((request) => `${request.method} ${request.url.href}`)).toEqual([
      `POST ${ROLLUP_URL}`,
      `POST ${PURGE_URL}`,
      `POST ${CLEANUP_URL}`,
      `DELETE ${REMOVE_URL}`,
      `POST ${IMAGE_CLEANUP_URL}`,
      `DELETE ${REMOVE_IMAGES_URL}`,
      `POST ${AGENT_CLEANUP_URL}`,
    ]);
    for (const request of requests) {
      expect(request.headers.get('apikey')).toBe('sb_secret_test');
      expect(request.headers.get('authorization')).toBeNull();
    }
    expect(JSON.parse(requests[3]?.body ?? 'null')).toEqual({ prefixes: LEFT_BEHIND });
    expect(JSON.parse(requests[5]?.body ?? 'null')).toEqual({ prefixes: IMAGES_LEFT_BEHIND });
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'usage_rolled_up', rows: 4, purged: 120 }),
    );
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'memories_purged', deleted: 3 }),
    );
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'documents_cleaned', abandoned: 1, files: 2 }),
    );
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'images_cleaned', abandoned: 2, files: 1 }),
    );
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'agent_runs_cleaned', ended: 2, deleted: 5 }),
    );
  });

  it('calls Storage only when files are left behind', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) => {
      if (request.url.href === ROLLUP_URL) return json({ rows: 0, purged: 0 });
      if (request.url.href === PURGE_URL) return json(0);
      if (request.url.href === CLEANUP_URL) return json({ abandoned: 0, paths: [] });
      if (request.url.href === IMAGE_CLEANUP_URL) return json({ abandoned: 0, paths: [] });
      if (request.url.href === AGENT_CLEANUP_URL) return json({ ended: 0, deleted: 0 });
      return unexpected(request);
    });
    await runScheduled(USAGE_ROLLUP_CRON, env);
    expect(requests.map((request) => request.url.href)).toEqual([
      ROLLUP_URL,
      PURGE_URL,
      CLEANUP_URL,
      IMAGE_CLEANUP_URL,
      AGENT_CLEANUP_URL,
    ]);
  });

  it('logs a failed job as an error, without throwing or stopping the others', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    interceptFetch((request) =>
      request.url.href === PURGE_URL ? json(0) : json({ message: 'boom' }, { status: 500 }),
    );
    await expect(runScheduled(USAGE_ROLLUP_CRON, env)).resolves.toBeUndefined();
    expect(logged(error).some((line) => line.includes('usage_rollup_failed'))).toBe(true);
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'memories_purged', deleted: 0 }),
    );

    interceptFetch((request) =>
      request.url.href === ROLLUP_URL
        ? json({ rows: 0, purged: 0 })
        : json({ message: 'boom' }, { status: 500 }),
    );
    await runScheduled(USAGE_ROLLUP_CRON, env);
    expect(logged(error).some((line) => line.includes('memory_purge_failed'))).toBe(true);
    expect(logged(error).some((line) => line.includes('document_cleanup_failed'))).toBe(true);
    expect(logged(error).some((line) => line.includes('image_cleanup_failed'))).toBe(true);
    expect(logged(error).some((line) => line.includes('agent_cleanup_failed'))).toBe(true);
  });

  it('runs nothing for a schedule it does not know', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    await runScheduled('0 0 * * *', env);
    expect(requests).toEqual([]);
    expect(logged(warn).some((line) => line.includes('cron_unknown'))).toBe(true);
  });
});
