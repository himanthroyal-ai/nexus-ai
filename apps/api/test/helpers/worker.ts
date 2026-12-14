import { exports } from 'cloudflare:workers';

/**
 * Time for the first request through the Worker's entry (`exports.default`), which loads all
 * its modules inside workerd. Alone that takes about 2 seconds; with every test file starting
 * at once it took up to 20 (2026-12-14), the time a test has (vitest.config.ts).
 */
export const WARM_UP_MS = 90_000;

/**
 * Loads the Worker before a file's tests, so its start isn't counted in a test's time:
 * `beforeAll(warmUp, WARM_UP_MS)`. It asks for an address the API doesn't have, which reads
 * and changes nothing.
 */
export async function warmUp(): Promise<void> {
  const response = await exports.default.fetch('https://nexus.example/api/v1/warm-up');
  await response.arrayBuffer();
}
