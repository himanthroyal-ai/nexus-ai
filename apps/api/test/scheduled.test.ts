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

const logged = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((call) => JSON.stringify(call[0]));

describe('scheduled jobs', () => {
  it('rolls model usage up every hour with the secret key, and logs what it did', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) =>
      request.url.href === ROLLUP_URL ? json({ rows: 4, purged: 120 }) : unexpected(request),
    );
    const ctx = createExecutionContext();
    worker.scheduled(
      createScheduledController({ cron: USAGE_ROLLUP_CRON, scheduledTime: Date.now() }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.headers.get('apikey')).toBe('sb_secret_test');
    expect(requests[0]?.headers.get('authorization')).toBeNull();
    expect(logged(info)).toContainEqual(
      JSON.stringify({ level: 'info', message: 'usage_rolled_up', rows: 4, purged: 120 }),
    );
  });

  it('logs a failed rollup as an error, without throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    interceptFetch(() => json({ message: 'boom' }, { status: 500 }));
    await expect(runScheduled(USAGE_ROLLUP_CRON, env)).resolves.toBeUndefined();
    expect(logged(error).some((line) => line.includes('usage_rollup_failed'))).toBe(true);
  });

  it('runs nothing for a schedule it does not know', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requests = interceptFetch(unexpected);
    await runScheduled('0 0 * * *', env);
    expect(requests).toEqual([]);
    expect(logged(warn).some((line) => line.includes('cron_unknown'))).toBe(true);
  });
});
