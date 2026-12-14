import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCsp, injectCsp, inlineScriptHashes, sha256Source } from '../scripts/csp.ts';

const hashOf = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

describe('inlineScriptHashes', () => {
  it('hashes inline scripts and skips external ones', () => {
    const html =
      '<head><script>a()</script><script src="/x.js" async=""></script>' +
      '<script async src="/y.js"></script><script id="t">b()</script></head>';
    expect(inlineScriptHashes(html)).toEqual([hashOf('a()'), hashOf('b()')]);
  });

  it('does not mistake data-src for src', () => {
    expect(inlineScriptHashes('<script data-src="z">c()</script>')).toEqual([hashOf('c()')]);
  });

  it('dedupes repeated scripts and ignores empty ones', () => {
    expect(inlineScriptHashes('<script>a()</script><script></script><script>a()</script>')).toEqual(
      [hashOf('a()')],
    );
  });

  it('hashes multi-line content after CRLF normalization, like the browser', () => {
    expect(sha256Source('a();\r\nb();')).toBe(hashOf('a();\nb();'));
  });
});

describe('injectCsp', () => {
  const page =
    '<!DOCTYPE html><html><head><meta charSet="utf-8"/><script>boot()</script></head><body></body></html>';

  it('puts the policy right after the charset, before any script', () => {
    const out = injectCsp(page);
    const metaAt = out.indexOf('http-equiv="Content-Security-Policy"');
    expect(metaAt).toBeGreaterThan(out.indexOf('charSet'));
    expect(metaAt).toBeLessThan(out.indexOf('<script>'));
    expect(out).toContain(hashOf('boot()'));
  });

  it('falls back to the start of <head> without a charset tag', () => {
    const out = injectCsp('<html><head lang="en"><title>x</title></head></html>');
    expect(out).toMatch(/^<html><head lang="en"><meta http-equiv="Content-Security-Policy"/);
  });

  it('refuses to add a second policy', () => {
    expect(() => injectCsp(injectCsp(page))).toThrow(/already has/);
  });

  it('refuses pages without a head', () => {
    expect(() => injectCsp('<p>hi</p>')).toThrow(/no <head>/);
  });
});

/** The policy as a map of directive name to its sources. */
function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split('; ').map((directive) => {
      const [name = '', ...sources] = directive.split(' ');
      return [name, sources];
    }),
  );
}

describe('buildCsp', () => {
  it('locks down everything except same-origin resources and hashed scripts', () => {
    const csp = buildCsp(["'sha256-abc'"]);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(directives(csp).get('script-src')).toEqual([
      "'self'",
      'https://challenges.cloudflare.com',
      "'sha256-abc'",
    ]);
  });

  it('lets the Turnstile check load its script and frame, and nothing else frame', () => {
    const policy = directives(buildCsp([]));
    // This site's own frame is the code sandbox; Turnstile's is the sign-up check.
    expect(policy.get('frame-src')).toEqual(["'self'", 'https://challenges.cloudflare.com']);
    expect(policy.get('default-src')).toEqual(["'self'"]);
  });

  it('shows profile pictures from the sign-in providers only', () => {
    expect(directives(buildCsp([])).get('img-src')).toEqual([
      "'self'",
      'data:',
      'blob:',
      'https://avatars.githubusercontent.com',
      'https://lh3.googleusercontent.com',
    ]);
  });

  it('lets the browser reach Supabase Auth and signed Storage links, and nothing else', () => {
    const policy = directives(buildCsp([], { supabaseUrl: 'https://abc.supabase.co/' }));
    expect(policy.get('connect-src')).toEqual([
      "'self'",
      'https://abc.supabase.co/auth/v1/',
      'https://abc.supabase.co/storage/v1/object/upload/sign/',
      'https://abc.supabase.co/storage/v1/object/sign/',
    ]);
  });

  it('keeps only the origin of the Supabase URL it is given', () => {
    const policy = directives(buildCsp([], { supabaseUrl: 'http://127.0.0.1:54321/rest/v1?x=1' }));
    expect(policy.get('connect-src')).toEqual([
      "'self'",
      'http://127.0.0.1:54321/auth/v1/',
      'http://127.0.0.1:54321/storage/v1/object/upload/sign/',
      'http://127.0.0.1:54321/storage/v1/object/sign/',
    ]);
  });

  it('allows only same-origin connections in a build without Supabase settings', () => {
    expect(directives(buildCsp([], { supabaseUrl: '' })).get('connect-src')).toEqual(["'self'"]);
    expect(directives(buildCsp([])).get('connect-src')).toEqual(["'self'"]);
  });

  it('rejects a Supabase URL that is not http(s)', () => {
    expect(() => buildCsp([], { supabaseUrl: 'javascript:alert(1)' })).toThrow(/http\(s\)/);
    expect(() => buildCsp([], { supabaseUrl: 'not a url' })).toThrow();
  });
});
