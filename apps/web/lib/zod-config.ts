import { z } from 'zod';

/**
 * Zod checks once whether it may compile its validators with `new Function`. The pages' policy
 * forbids that (no 'unsafe-eval'), so the check is refused, and Firefox reports each refusal as a
 * policy violation. Jitless, zod doesn't try: it validates the same way it does after a refusal.
 * Imported first by the auth provider, which every page loads.
 */
z.config({ jitless: true });
