import type { Db } from '../db/client';
import { log, serializeError } from '../log';

/**
 * The models an administrator has switched off (model_switches), read with the caller's token
 * at the start of each turn and for the model picker. A switched-off model is never routed to,
 * and can't be chosen. Without a reading, every model counts as on: a switch is a control for
 * the administrator, and must not stop chats when the read fails.
 */
export async function switchedOffModels(db: Db, traceId: string): Promise<Set<string>> {
  const { data, error } = await db.from('model_switches').select('model_id').eq('enabled', false);
  if (error) {
    log('warn', 'model_switches_unread', { traceId, error: serializeError(error) });
    return new Set();
  }
  return new Set(data.map((row) => row.model_id));
}
