import { describe, expect, it } from 'vitest';
import { releaseProblems } from '../scripts/release-guard.ts';

// Shapes only: put together at run time, so nothing here looks like a real key to a scanner.
const RELEASE = {
  NEXUS_RELEASE: 'production',
  NEXT_PUBLIC_SUPABASE_URL: `https://${'abcd'.repeat(5)}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: `sb_publishable_${'Ab1_'.repeat(6)}`,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: `0x${'4AAAAAAA'.repeat(3)}`,
};
const clean = { envLocalExists: false };

describe('releaseProblems (Phase 11)', () => {
  it('lets every build that isn’t a release go ahead, whatever its settings', () => {
    expect(releaseProblems({}, { envLocalExists: true })).toEqual([]);
    expect(
      releaseProblems(
        { NEXUS_RELEASE: '', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321' },
        { envLocalExists: true },
      ),
    ).toEqual([]);
  });

  it('lets a release with the hosted project’s settings go ahead', () => {
    expect(releaseProblems(RELEASE, clean)).toEqual([]);
  });

  it('stops a release made where the local settings file exists', () => {
    expect(releaseProblems(RELEASE, { envLocalExists: true })).toEqual([
      'apps/web/.env.local holds local settings; a release is built in CI without it',
    ]);
  });

  it.each([
    ['the local stack', 'http://127.0.0.1:54321'],
    ['localhost', 'https://localhost'],
    ['plain http', `http://${'abcd'.repeat(5)}.supabase.co`],
    ['a trailing path', `https://${'abcd'.repeat(5)}.supabase.co/auth`],
    ['another domain', `https://${'abcd'.repeat(5)}.supabase.co.example.com`],
    ['a short ref', 'https://abc.supabase.co'],
    ['nothing', undefined],
  ])('stops a release whose Supabase address is %s', (_label, url) => {
    expect(releaseProblems({ ...RELEASE, NEXT_PUBLIC_SUPABASE_URL: url }, clean)).toEqual([
      'NEXT_PUBLIC_SUPABASE_URL must be https://<project-ref>.supabase.co',
    ]);
  });

  it.each([['sb_secret_x'.padEnd(40, 'x')], ['eyJhbGciOiJIUzI1NiJ9'], [undefined]])(
    'stops a release whose publishable key is %s',
    (key) => {
      expect(
        releaseProblems({ ...RELEASE, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key }, clean),
      ).toEqual([
        'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key (sb_publishable_…)',
      ]);
    },
  );

  it.each([
    ['1x00000000000000000000AA'],
    ['2x00000000000000000000AB'],
    ['3x00000000000000000000FF'],
  ])('stops a release with Turnstile’s test site key %s', (key) => {
    expect(releaseProblems({ ...RELEASE, NEXT_PUBLIC_TURNSTILE_SITE_KEY: key }, clean)).toEqual([
      'NEXT_PUBLIC_TURNSTILE_SITE_KEY is one of Cloudflare’s test keys',
    ]);
  });

  it('stops a release without a Turnstile site key', () => {
    expect(
      releaseProblems({ ...RELEASE, NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined }, clean),
    ).toEqual(['NEXT_PUBLIC_TURNSTILE_SITE_KEY must be a Turnstile site key (0x…)']);
  });

  it('stops a release that sends the API to another origin', () => {
    expect(
      releaseProblems({ ...RELEASE, NEXT_PUBLIC_API_ORIGIN: 'http://localhost:8787' }, clean),
    ).toEqual(['NEXT_PUBLIC_API_ORIGIN must be unset: the live site serves its API itself']);
  });

  it('stops on an unknown release name, and lists every problem at once', () => {
    expect(releaseProblems({ NEXUS_RELEASE: 'prod' }, clean)).toEqual([
      'NEXUS_RELEASE must be "production" or unset',
    ]);
    expect(releaseProblems({ NEXUS_RELEASE: 'production' }, { envLocalExists: true })).toHaveLength(
      4,
    );
  });
});
