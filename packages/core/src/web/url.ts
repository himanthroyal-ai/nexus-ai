/**
 * Web addresses as search results give them, made comparable (ARCHITECTURE §9, Research). An
 * address in a result is untrusted text: only an absolute `http(s)` address with a host and no
 * user name or password is used. Whether it may be fetched is decided later, by the page fetch's
 * guard (SECURITY §7).
 */

/** Longer addresses are refused: no page we cite needs one, and they bloat every prompt. */
export const MAX_URL_LENGTH = 2_048;

/** Query parameters that only track a visit and never change the page. */
const TRACKING =
  /^(?:utm_[a-z0-9_]+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|twclid|ttclid|li_fat_id|mc_cid|mc_eid|igshid|_hsenc|_hsmi|_ga|_gl|ref_src|srsltid|vero_id|oly_anon_id|oly_enc_id|rb_clickid|s_cid|ncid|ocid)$/i;

/** A query parameter's name, decoded; the raw text when it can't be. */
function parameterName(pair: string): string {
  const name = pair.split('=', 1)[0] ?? '';
  try {
    return decodeURIComponent(name.replace(/\+/g, ' '));
  } catch {
    return name;
  }
}

/**
 * The address to show and to fetch: its fragment and tracking parameters dropped, the rest as
 * given. Undefined when it isn't an absolute `http(s)` address with a host and no credentials.
 */
export function canonicalUrl(raw: string): string | undefined {
  const text = raw.trim();
  if (text.length === 0 || text.length > MAX_URL_LENGTH) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  const host = url.hostname.replace(/\.$/, '');
  if (host === '') return undefined;
  url.hostname = host;
  url.hash = '';
  // The query is filtered as text, so the parameters kept stay exactly as written.
  if (url.search.length > 1) {
    const pairs = url.search.slice(1).split('&');
    const kept = pairs.filter((pair) => !TRACKING.test(parameterName(pair)));
    if (kept.length !== pairs.length) url.search = kept.length > 0 ? `?${kept.join('&')}` : '';
  }
  return url.href.length > MAX_URL_LENGTH ? undefined : url.href;
}

/**
 * A key that two addresses of the same page share, as far as can be told without fetching: the
 * scheme, a leading `www.`, a trailing slash and the order of the query's parameters don't count.
 * Takes an address `canonicalUrl` returned.
 */
export function urlKey(canonical: string): string {
  const url = new URL(canonical);
  const host = url.hostname.replace(/^www\./, '');
  const port = url.port === '' ? '' : `:${url.port}`;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const query = url.search.slice(1).split('&').filter(Boolean).sort().join('&');
  return `${host}${port}${path}${query === '' ? '' : `?${query}`}`;
}

/** The site an address belongs to, as people name it: its host without a leading `www.`. */
export function siteOf(canonical: string): string {
  return new URL(canonical).hostname.replace(/^www\./, '');
}

/** A title, a separator (" - ", " | ", " — ", " · ", " :: "), and a last part without one. */
const TITLE_SUFFIX =
  /^(.{3,}?)\s+[-|\u2013\u2014\u00b7:]{1,2}\s+([^-|\u2013\u2014\u00b7:]{3,60})$/u;

/** Letters and digits only, lower case: how a site's name is compared. */
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * A page's title without the site's name at its end ("Moon - Wikipedia" on en.wikipedia.org
 * is "Moon"): a citation shows the site anyway. The last part goes only when it is mostly the
 * site's own name, so "Java - Python compared" on python.org keeps every word.
 */
export function titleWithoutSite(title: string, site: string): string {
  const match = TITLE_SUFFIX.exec(title);
  const kept = match?.[1];
  const name = letters(match?.[2] ?? '');
  if (kept === undefined || name.length < 3) return title;
  const labels = site.toLowerCase().split('.');
  const named =
    letters(site).includes(name) ||
    labels.some(
      (label) => label.length >= 3 && name.includes(label) && 2 * label.length >= name.length,
    );
  return named ? kept : title;
}
