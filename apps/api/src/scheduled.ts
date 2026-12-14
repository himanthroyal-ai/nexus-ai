import { attachmentFiles, documentFiles, systemRepo } from './db/system-repo';
import { log, serializeError } from './log';

/**
 * Hourly, at seven past (wrangler.jsonc `triggers`): model_usage rolled up into daily totals,
 * expired memories deleted, abandoned uploads and orphaned files cleared (documents and
 * pictures), and agent runs left behind ended.
 */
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
  const system = systemRepo(env);
  // Each job on its own: one failing doesn't hold up the other.
  try {
    const result = await system.rollupUsage();
    log('info', 'usage_rolled_up', result);
  } catch (error) {
    log('error', 'usage_rollup_failed', { error: serializeError(error) });
  }
  try {
    const deleted = await system.purgeExpiredMemories();
    log('info', 'memories_purged', { deleted });
  } catch (error) {
    log('error', 'memory_purge_failed', { error: serializeError(error) });
  }
  try {
    // Documents unfinished for a day are deleted; their files, and any file no document owns
    // (a failed one's, or one whose deletion didn't reach Storage), go next. A file not deleted
    // now is returned again the next hour.
    const { abandoned, paths } = await system.cleanupDocuments();
    if (paths.length > 0) await documentFiles(env).remove(paths);
    log('info', 'documents_cleaned', { abandoned, files: paths.length });
  } catch (error) {
    log('error', 'document_cleanup_failed', { error: serializeError(error) });
  }
  try {
    // Pictures never sent for a day are deleted; their files, and any picture file nothing
    // owns (its conversation or account was deleted), go next.
    const { abandoned, paths } = await system.cleanupAttachments();
    if (paths.length > 0) await attachmentFiles(env).remove(paths);
    log('info', 'images_cleaned', { abandoned, files: paths.length });
  } catch (error) {
    log('error', 'image_cleanup_failed', { error: serializeError(error) });
  }
  try {
    // A run still working after an hour was left by a request that died; one paused for an
    // hour, or waiting a week for approval, by its user. Runs that ended a month ago go.
    const result = await system.cleanupAgentRuns();
    log('info', 'agent_runs_cleaned', result);
  } catch (error) {
    log('error', 'agent_cleanup_failed', { error: serializeError(error) });
  }
}
