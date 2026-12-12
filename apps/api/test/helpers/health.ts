import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { COORDINATOR_NAME } from '../../src/routing/coordinator';

/** The one ModelCoordinator, as the API reaches it. */
export function coordinator() {
  return env.MODEL_COORDINATOR.get(env.MODEL_COORDINATOR.idFromName(COORDINATOR_NAME));
}

/**
 * Forgets every model's health, so one test's staged outage can't shape the next. A report
 * the last test's turn sent arrives first: an object handles its requests in order.
 */
export async function resetModelHealth(): Promise<void> {
  await runInDurableObject(coordinator(), async (_instance, state) => {
    await state.storage.deleteAll();
  });
}
