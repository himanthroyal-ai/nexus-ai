// wrangler (dev, types, deploy --dry-run) and the Vitest plugin refuse to start when the
// assets directory is missing. The real files come from `pnpm --filter @nexus/web build`;
// for API-only work an empty directory is enough.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

mkdirSync(fileURLToPath(new URL('../../web/out', import.meta.url)), { recursive: true });
