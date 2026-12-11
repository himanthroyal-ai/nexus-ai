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

describe('buildCsp', () => {
  it('locks down everything except same-origin resources and hashed scripts', () => {
    const csp = buildCsp(["'sha256-abc'"]);
    expect(csp).toContain("script-src 'self' 'sha256-abc'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });
});
