// The Cloudflare API token that Wrangler needs for Workers AI, which runs only on Cloudflare.
// It comes from CLOUDFLARE_API_TOKEN; on Windows a variable set after this terminal opened is
// only in the registry, so look there too. Callers pass it to Wrangler alone, never print it.
import { execFileSync } from 'node:child_process';

/** @returns {string | undefined} */
export function cloudflareToken() {
  let token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!token && process.platform === 'win32') {
    try {
      const registry = execFileSync(
        'reg',
        ['query', 'HKCU\\Environment', '/v', 'CLOUDFLARE_API_TOKEN'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      token = /CLOUDFLARE_API_TOKEN\s+REG_(?:EXPAND_)?SZ\s+(\S+)/.exec(registry)?.[1];
    } catch {
      // Not set.
    }
  }
  return token || undefined;
}
