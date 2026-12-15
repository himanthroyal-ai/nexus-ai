/**
 * Which web addresses the Worker may fetch (SECURITY §7): public pages only. A search result, a
 * page or a model can name any address, so each is checked before every request, redirects
 * included: `http` and `https` on their usual ports, no user name or password, no name that
 * only a private network knows, and no IP address outside the public internet.
 *
 * The check reads the address after the URL parser has normalized it, so other spellings of an
 * address (`0x7f.1`, `2130706433`, full-width digits, percent-encoded names) are seen as what
 * they are. Names are not looked up: each lookup would cost one of a request's 50 subrequests.
 * A public name that resolves to a private address therefore passes, unless it spells the address
 * out (`10.0.0.1.nip.io`); deployed, the Worker's requests leave from Cloudflare's network.
 */
import { MAX_URL_LENGTH } from './url';

export type AddressRefusal =
  /** Not a URL, or too long. */
  | 'invalid'
  /** Not `http` or `https`. */
  | 'scheme'
  /** A user name or password in the address. */
  | 'credentials'
  /** A port other than 80 and 443. */
  | 'port'
  /** An IP address outside the public internet: private, loopback, link-local, metadata. */
  | 'private_ip'
  /** A name only a private network knows: `localhost`, `printer.local`, `db.internal`. */
  | 'internal_host';

export type AddressCheck =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: AddressRefusal };

/** Dotted-decimal IPv4, as the URL parser writes every IPv4 host. */
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** An IPv4 address spelled out in a name, with dots or dashes: `10.0.0.1.nip.io`. */
const SPELLED_IPV4 = /(?:^|[.-])(\d{1,3})[.-](\d{1,3})[.-](\d{1,3})[.-](\d{1,3})(?=$|[.-])/g;

/** An IPv4 address in hex, as one part of a label: `app-7f000001.nip.io`. */
const HEX_IPV4 = /^[0-9a-f]{8}$/;

/**
 * Services that answer any name below them with the address it spells, in hex too. Hex is read
 * only below these: elsewhere, eight hex digits are more often a preview's hash
 * (`f3a9c1d2.app.pages.dev`) than an address.
 */
const SPELLING_SERVICES = ['nip.io', 'sslip.io', 'xip.io'];

/**
 * Public names that point at the computer asking, below them too, from lists of SSRF tricks.
 * Any public name can point anywhere, so this list only catches the famous ones (see above).
 */
const LOOPBACK_NAMES = ['localtest.me', 'lvh.me', 'vcap.me', 'localho.st'];

/** An IPv4 address as an unsigned 32-bit number; undefined when `text` isn't one. */
function ipv4Number(text: string): number | undefined {
  const parts = IPV4.exec(text)?.slice(1).map(Number);
  if (!parts || parts.some((part) => part > 255)) return undefined;
  return parts.reduce((value, part) => value * 256 + part, 0);
}

/**
 * IPv4 blocks outside the public internet (the IANA special-purpose registry), as
 * `address/prefix`, and one public address no one outside a cloud may reach.
 */
const SPECIAL_IPV4 = [
  '0.0.0.0/8', // "this network"
  '10.0.0.0/8', // private
  '100.64.0.0/10', // carrier-grade NAT; Alibaba Cloud's metadata is 100.100.100.200
  '127.0.0.0/8', // loopback
  '169.254.0.0/16', // link-local: the metadata service of AWS, Google Cloud, Azure and others
  '172.16.0.0/12', // private
  '192.0.0.0/24', // protocol assignments
  '192.0.2.0/24', // documentation
  '192.88.99.0/24', // 6to4 relays, retired
  '192.168.0.0/16', // private
  '198.18.0.0/15', // benchmarking
  '198.51.100.0/24', // documentation
  '203.0.113.0/24', // documentation
  '224.0.0.0/4', // multicast
  '240.0.0.0/4', // reserved, and broadcast
  '168.63.129.16/32', // Azure's host address for its virtual machines
].map((block) => {
  const [address = '', prefix = ''] = block.split('/');
  return { base: ipv4Number(address) ?? 0, bits: Number(prefix) };
});

/** Top-level names no public site has (RFC 6761, RFC 8375, and common private ones). */
const INTERNAL_TOP_LEVEL = new Set([
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'private',
  'corp',
  'home',
  'lan',
  'arpa',
  'test',
  'example',
  'invalid',
  'onion',
  'alt',
  'svc',
  'default',
]);

function isPublicIPv4(address: number): boolean {
  return !SPECIAL_IPV4.some(
    ({ base, bits }) =>
      Math.floor(address / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)),
  );
}

/** An IPv6 address's eight groups; undefined when `text` isn't one. */
function ipv6Groups(text: string): number[] | undefined {
  let source = text.toLowerCase();
  // A trailing IPv4 address is two groups.
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(source)?.[1];
  if (tail !== undefined) {
    const value = ipv4Number(tail);
    if (value === undefined) return undefined;
    const high = Math.floor(value / 65_536).toString(16);
    const low = (value % 65_536).toString(16);
    source = `${source.slice(0, -tail.length)}${high}:${low}`;
  }
  const halves = source.split('::');
  if (halves.length > 2) return undefined;
  const groups = (half: string | undefined) => (half ? half.split(':') : []);
  const head = groups(halves[0]);
  const rest = groups(halves[1]);
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const all = [...head, ...Array<string>(Math.max(0, missing)).fill('0'), ...rest];
  if (all.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;
  return all.map((group) => Number.parseInt(group, 16));
}

/**
 * Only global unicast (2000::/3) is public, less its blocks for documentation and for protocols
 * that carry an IPv4 address inside (6to4, Teredo). Everything else is loopback, link-local,
 * unique local (AWS's metadata is fd00:ec2::254), multicast, IPv4-mapped or reserved.
 */
function isPublicIPv6(groups: readonly number[]): boolean {
  const [first = 0, second = 0] = groups;
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (second < 0x0200 || second === 0x0db8)) return false;
  if (first === 0x2002) return false;
  if (first === 0x3fff && second < 0x1000) return false;
  return true;
}

/** Whether `name` is `domain` or a name below it. */
function isAtOrBelow(name: string, domain: string): boolean {
  return name === domain || name.endsWith(`.${domain}`);
}

/**
 * Whether a label below a site's own name spells out an address that isn't public: IPv6 with
 * dashes for colons (`--1.sslip.io` is ::1), or, below a spelling service, IPv4 in hex. Punycode
 * labels (`xn--...`) start with letters no address has, so they never read as one.
 */
function spellsPrivateAddress(label: string, hex: boolean): boolean {
  if (/^[0-9a-f-]+$/.test(label) && label.includes('-')) {
    const groups = ipv6Groups(label.replaceAll('-', ':'));
    if (groups && !isPublicIPv6(groups)) return true;
  }
  return (
    hex &&
    label.split('-').some((part) => HEX_IPV4.test(part) && !isPublicIPv4(Number.parseInt(part, 16)))
  );
}

/** Whether a host name can be a public site's: at least two labels, and no private ending. */
function isPublicName(host: string): boolean {
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  const labels = name.split('.');
  const top = labels.at(-1) ?? '';
  if (labels.length < 2 || top === '' || INTERNAL_TOP_LEVEL.has(top)) return false;
  if (LOOPBACK_NAMES.some((domain) => isAtOrBelow(name, domain))) return false;
  for (const match of name.matchAll(SPELLED_IPV4)) {
    const spelled = ipv4Number(match.slice(1, 5).join('.'));
    if (spelled !== undefined && !isPublicIPv4(spelled)) return false;
  }
  const hex = SPELLING_SERVICES.some((domain) => isAtOrBelow(name, domain));
  return !labels.slice(0, -2).some((label) => spellsPrivateAddress(label, hex));
}

const refuse = (reason: AddressRefusal): AddressCheck => ({ ok: false, reason });

/** Whether the Worker may fetch `raw`, and the normalized URL to fetch when it may. */
export function checkWebAddress(raw: string): AddressCheck {
  if (raw.length > MAX_URL_LENGTH) return refuse('invalid');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse('invalid');
  }
  if (url.href.length > MAX_URL_LENGTH) return refuse('invalid');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return refuse('scheme');
  if (url.username !== '' || url.password !== '') return refuse('credentials');
  if (url.port !== '' && url.port !== '80' && url.port !== '443') return refuse('port');

  const host = url.hostname;
  if (host.startsWith('[')) {
    const groups = ipv6Groups(host.slice(1, -1));
    return groups && isPublicIPv6(groups) ? { ok: true, url } : refuse('private_ip');
  }
  const ipv4 = ipv4Number(host);
  if (ipv4 !== undefined) return isPublicIPv4(ipv4) ? { ok: true, url } : refuse('private_ip');
  return isPublicName(host) ? { ok: true, url } : refuse('internal_host');
}
