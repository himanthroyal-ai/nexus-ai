import { createHash } from 'node:crypto';

export interface CspSettings {
  /** NEXT_PUBLIC_SUPABASE_URL, as built into the pages. */
  supabaseUrl?: string | undefined;
}

/** Cloudflare Turnstile (the onboarding bot check): its script and its iframe. */
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Profile pictures from the sign-in providers (GitHub, Google). */
const AVATAR_ORIGINS = [
  'https://avatars.githubusercontent.com',
  'https://lh3.googleusercontent.com',
];

/**
 * The Supabase paths the browser calls itself; all other data goes through our API. Auth:
 * sign-in, token refresh, sign-out. Storage: only through a short-lived link our API signed
 * for one file, to send a document's file (`upload/sign`) and to read it back for the viewer
 * (`sign`). A source ending in "/" allows every path below it and nothing else.
 */
export function supabaseSources(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl) return [];
  const url = new URL(supabaseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL must be an http(s) URL');
  }
  return ['/auth/v1/', '/storage/v1/object/upload/sign/', '/storage/v1/object/sign/'].map(
    (path) => `${url.origin}${path}`,
  );
}

/**
 * Content-Security-Policy for the statically exported pages.
 *
 * A static export has no server to mint per-request nonces, so inline scripts (Next's
 * bootstrap/RSC payload scripts and our theme script) are allowed by their SHA-256 hashes,
 * computed per page after the build. Any other inline script — e.g. one smuggled in through
 * a rendering bug — is blocked.
 *
 * `frame-ancestors` is ignored in <meta> policies, so framing is denied by `public/_headers`.
 * Styles allow 'unsafe-inline' because style attributes can't be hashed practically; style
 * injection is far less dangerous than script injection.
 *
 * Every page gets the same allow-list: the app moves between pages without reloading, so the
 * policy of the page it was first loaded on stays in force.
 */
export function buildCsp(scriptHashes: readonly string[], settings: CspSettings = {}): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", TURNSTILE_ORIGIN, ...scriptHashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self' data: blob:", ...AVATAR_ORIGINS].join(' '),
    "font-src 'self'",
    ["connect-src 'self'", ...supabaseSources(settings.supabaseUrl)].join(' '),
    `frame-src 'self' ${TURNSTILE_ORIGIN}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

// <script> elements without a src attribute. Script content is raw text in HTML (no entity
// decoding), so the captured text is exactly what the browser hashes.
const INLINE_SCRIPT = /<script\b(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi;

export function sha256Source(text: string): string {
  // The HTML parser normalizes CRLF to LF before the script text exists.
  const normalized = text.replace(/\r\n?/g, '\n');
  return `'sha256-${createHash('sha256').update(normalized, 'utf8').digest('base64')}'`;
}

/** Unique hash sources for every non-empty inline script, in first-seen order. */
export function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    const text = match[1] ?? '';
    if (text.length > 0) hashes.add(sha256Source(text));
  }
  return [...hashes];
}

const CSP_META = /<meta\s+http-equiv=["']?Content-Security-Policy["']?[^>]*>/i;
const CHARSET_META = /<meta\s+charset=["']?[\w-]+["']?\s*\/?>/i;
const HEAD_OPEN = /<head(\s[^>]*)?>/i;

export function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/**
 * Returns the page with a CSP <meta> tag placed before any script, right after the charset
 * declaration (which must stay within the first 1024 bytes).
 */
export function injectCsp(html: string, settings: CspSettings = {}): string {
  if (CSP_META.test(html)) throw new Error('Page already has a Content-Security-Policy meta tag');

  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(
    buildCsp(inlineScriptHashes(html), settings),
  )}"/>`;

  const charset = CHARSET_META.exec(html);
  if (charset) {
    const end = charset.index + charset[0].length;
    return html.slice(0, end) + meta + html.slice(end);
  }
  const head = HEAD_OPEN.exec(html);
  if (!head) throw new Error('Page has no <head> element');
  const end = head.index + head[0].length;
  return html.slice(0, end) + meta + html.slice(end);
}
