import { describe, expect, it } from 'vitest';
import { isDeployableSupabaseUrl, supabaseSettings } from '../src/config';

const settings = (environment: string, url: string) =>
  supabaseSettings({
    ENVIRONMENT: environment,
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
  } as unknown as Cloudflare.Env);

describe('Supabase settings (Phase 11)', () => {
  it.each([
    ['https://abcdefghijklmnopqrst.supabase.co'],
    ['https://abcdefghijklmnopqrst.supabase.co/'],
    ['https://project.supabase.test'],
  ])('a deployed Worker may use %s', (url) => {
    expect(settings('production', url).url).toBe(url.replace(/\/$/, ''));
  });

  it.each([
    ['the local stack', 'http://127.0.0.1:54321'],
    ['plain http', 'http://abcdefghijklmnopqrst.supabase.co'],
    ['localhost', 'https://localhost'],
    ['a name under localhost', 'https://db.localhost'],
    ['an IPv4 address', 'https://10.0.0.5'],
    ['an IPv6 address', 'https://[::1]'],
    ['another port', 'https://abcdefghijklmnopqrst.supabase.co:8443'],
    ['a user name', 'https://user@abcdefghijklmnopqrst.supabase.co'],
    ['a one-word name', 'https://supabase'],
    ['not an address', 'nope'],
  ])('refuses %s in production', (_label, url) => {
    expect(isDeployableSupabaseUrl(url)).toBe(false);
    expect(() => settings('production', url)).toThrow('SUPABASE_URL must be a hosted project');
  });

  it('allows the local stack outside production', () => {
    expect(settings('development', 'http://127.0.0.1:54321').issuer).toBe(
      'http://127.0.0.1:54321/auth/v1',
    );
    expect(settings('test', 'http://127.0.0.1:54321').url).toBe('http://127.0.0.1:54321');
  });
});
