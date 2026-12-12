import { systemRepo } from './db/system-repo';
import { log, serializeError } from './log';

/** Hourly, at seven past: model_usage rolled up into daily totals (wrangler.jsonc `triggers`). */
export const USAGE_ROLLUP_CRON = '7 * * * *';

/**
 * Runs a cron job (ARCHITECTURE §11). Cron runs get 10 ms of CPU like any request, so each job
 * only calls a SQL function and logs what it did.
 */
export async function runScheduled(cron: string, env: Cloudflare.Env): Promise<void> {
  if (cron !== USAGE_ROLLUP_CRON) {
    log('warn', 'cron_unknown', { cron });
    return;
  }
  try {
    const result = await systemRepo(env).rollupUsage();
    log('info', 'usage_rolled_up', result);
  } catch (error) {
    log('error', 'usage_rollup_failed', { error: serializeError(error) });
  }
}
