/**
 * Runs before `next build` (see package.json "build"), with Node's built-in TypeScript support:
 *   node scripts/release-guard.ts
 *
 * A build for the live site (NEXUS_RELEASE=production, set only by the deploy job in
 * .github/workflows/deploy.yml) stops unless its public settings are the hosted project's. The
 * local settings `pnpm dev:env` writes to .env.local (the local stack at 127.0.0.1, Cloudflare's
 * Turnstile test keys) can then never reach the live site, even from a build on this computer.
 * Every other build is unaffected. Only names are reported, never values.
 *
 * Settings come from the same .env files `next build` reads, loaded the same way.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import nextEnv from '@next/env';

/** A hosted project's address: https://<20-character ref>.supabase.co, nothing more. */
const HOSTED_SUPABASE_URL = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
/** Cloudflare's published Turnstile test site keys (always pass, always fail, and so on). */
const TURNSTILE_TEST_SITE_KEY = /^[0-9]x0{20}[A-Z]{2}$/;
/** A Turnstile site key: 0x, then letters, digits, - and _. */
const TURNSTILE_SITE_KEY = /^0x[\w-]{16,}$/;

/** Why a build for the live site must stop; empty when it may go ahead. */
export function releaseProblems(
  env: Readonly<Record<string, string | undefined>>,
  { envLocalExists }: { envLocalExists: boolean },
): string[] {
  const release = env.NEXUS_RELEASE;
  if (release === undefined || release === '') return [];
  if (release !== 'production') return ['NEXUS_RELEASE must be "production" or unset'];

  const problems: string[] = [];
  if (envLocalExists) {
    problems.push('apps/web/.env.local holds local settings; a release is built in CI without it');
  }
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  if (!HOSTED_SUPABASE_URL.test(url)) {
    problems.push('NEXT_PUBLIC_SUPABASE_URL must be https://<project-ref>.supabase.co');
  }
  if (!/^sb_publishable_[\w-]{16,}$/.test(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '')) {
    problems.push(
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key (sb_publishable_…)',
    );
  }
  const siteKey = env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
  if (TURNSTILE_TEST_SITE_KEY.test(siteKey)) {
    problems.push('NEXT_PUBLIC_TURNSTILE_SITE_KEY is one of Cloudflare’s test keys');
  } else if (!TURNSTILE_SITE_KEY.test(siteKey)) {
    problems.push('NEXT_PUBLIC_TURNSTILE_SITE_KEY must be a Turnstile site key (0x…)');
  }
  if ((env.NEXT_PUBLIC_API_ORIGIN ?? '') !== '') {
    problems.push('NEXT_PUBLIC_API_ORIGIN must be unset: the live site serves its API itself');
  }
  return problems;
}

if (import.meta.main) {
  const webDir = path.resolve(import.meta.dirname, '..');
  // Production mode, like `next build`: .env.production.local, .env.local, .env.production, .env.
  nextEnv.loadEnvConfig(webDir, false, {
    info: () => undefined,
    error: (...args: unknown[]) => {
      console.error(...args);
    },
  });
  const problems = releaseProblems(process.env, {
    envLocalExists: existsSync(path.join(webDir, '.env.local')),
  });
  if (problems.length > 0) {
    console.error(
      `Refusing to build for the live site:\n${problems.map((p) => `  ${p}`).join('\n')}`,
    );
    process.exit(1);
  }
  if (process.env.NEXUS_RELEASE === 'production') {
    console.log('Release settings: the hosted project, real Turnstile keys');
  }
}
