import { describe, expect, it } from 'vitest';
import { findLeaks, suspiciousPublicNames } from '../scripts/leak-guard.ts';

const SERVER_KEY = 'not-a-real-secret-0123456789';
// PEM headers are put together at run time: a literal one in this file would trip secret scanners.
const pemBegin = (label: string) => `-----BEGIN ${label}-----`;

describe('findLeaks', () => {
  it('finds Supabase secret keys and private keys by their shape', () => {
    const leaks = findLeaks(
      [
        { file: 'a.js', text: 'x="sb_secret_fake"' },
        { file: 'b.txt', text: `${pemBegin('PRIVATE KEY')}\nMIIE` },
        { file: 'c.txt', text: pemBegin('EC PRIVATE KEY') },
        { file: 'ok.js', text: `sb_publishable_abc; ${pemBegin('PUBLIC KEY')}` },
      ],
      {},
    );
    expect(leaks).toEqual([
      { file: 'a.js', finding: 'a Supabase secret key (sb_secret_…)' },
      { file: 'b.txt', finding: 'a private key (PEM)' },
      { file: 'c.txt', finding: 'a private key (PEM)' },
    ]);
  });

  it('finds a Groq API key by its shape, whatever variable it came from', () => {
    // Put together at run time: a literal key-shaped string would trip secret scanners.
    const groqKey = `gsk_${'A1b2'.repeat(10)}`;
    expect(
      findLeaks(
        [
          { file: 'a.js', text: `x="${groqKey}"` },
          { file: 'ok.js', text: 'const prefix = "gsk_"; const test = "gsk_test_key";' },
        ],
        {},
      ),
    ).toEqual([{ file: 'a.js', finding: 'a Groq API key (gsk_…)' }]);
  });

  it('finds the value of a secret-looking build variable, naming only the variable', () => {
    const leaks = findLeaks([{ file: 'app.js', text: `fetch(u,{key:"${SERVER_KEY}"})` }], {
      SOME_API_TOKEN: SERVER_KEY,
    });
    expect(leaks).toEqual([{ file: 'app.js', finding: 'the value of SOME_API_TOKEN' }]);
    expect(JSON.stringify(leaks)).not.toContain(SERVER_KEY);
  });

  it('ignores public variables, ordinary names and values too short to be telling', () => {
    const text = `${SERVER_KEY} short-value https://abc.supabase.co`;
    expect(
      findLeaks([{ file: 'app.js', text }], {
        NEXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co',
        PATH: SERVER_KEY,
        DB_PASSWORD: 'short-value',
        EMPTY_SECRET: '',
        UNSET_SECRET: undefined,
      }),
    ).toEqual([]);
  });
});

describe('suspiciousPublicNames', () => {
  it('flags public variables named like secrets', () => {
    expect(
      suspiciousPublicNames({
        NEXT_PUBLIC_SUPABASE_URL: 'u',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'k',
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'k',
        NEXT_PUBLIC_SUPABASE_SECRET_KEY: 's',
        NEXT_PUBLIC_GITHUB_TOKEN: 't',
        SUPABASE_SECRET_KEY: 'server-only, fine',
      }),
    ).toEqual(['NEXT_PUBLIC_GITHUB_TOKEN', 'NEXT_PUBLIC_SUPABASE_SECRET_KEY']);
  });
});
