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

const logged = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((call) => JSON.stringify(call[0]));

describe('scheduled jobs', () => {
  it('rolls model usage up and purges expired memories every hour, with the secret key', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) => {
      if (request.url.href === ROLLUP_URL) return json({ rows: 4, purged: 120 });
      if (request.url.href === PURGE_URL) return json(3);
      return unexpected(request);
    });
    const ctx = createExecutionContext();
    worker.scheduled(
      createScheduledController({ cron: USAGE_ROLLUP_CRON, scheduledTime: Date.now() }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(requests.map((request) => request.url.href)).toEqual([ROLLUP_URL, PURGE_URL]);
    for (const request of requests) {
      expect(request.method).toBe('POST');
      expect(request.headers.get('apikey')).toBe('sb_secret_test');
      expect(request.headers.get('authorization')).toBeNull();
    }
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'usage_rolled_up', rows: 4, purged: 120 }),
    );
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'memories_purged', deleted: 3 }),
    );
  });

  it('logs a failed job as an error, without throwing or stopping the other', async () => {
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
  });

  it('runs nothing for a schedule it does not know', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    await runScheduled('0 0 * * *', env);
    expect(requests).toEqual([]);
    expect(logged(warn).some((line) => line.includes('cron_unknown'))).toBe(true);
  });
});
