/**
 * Scoring the sources of a research answer (ARCHITECTURE §9, Research): by the kind of site, how
 * recent the page is, and how many other sites agree with it. A score orders sources and their
 * passages; it never stands for the truth of what a page says, and a page of any kind can still
 * be read and cited.
 */
import type { SearchFreshness } from './search';
import { canonicalUrl, siteOf } from './url';

export const SOURCE_KINDS = [
  'official',
  'academic',
  'reference',
  'news',
  'other',
  'forum',
  'social',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** How far a kind of site is trusted before anything on it is read: a start, not a verdict. */
export const SOURCE_KIND_TRUST: Readonly<Record<SourceKind, number>> = {
  official: 1,
  academic: 0.95,
  reference: 0.85,
  news: 0.75,
  other: 0.5,
  forum: 0.4,
  social: 0.3,
};

/** How much each part counts in a source's score. */
const WEIGHTS = { kind: 0.5, recency: 0.2, agreement: 0.3 } as const;

const listed = (...lists: string[]): ReadonlySet<string> => new Set(lists.join(' ').split(' '));

/** Governments and the bodies they share, by the end of the host: `.gov`, `gov.uk`, `gouv.fr`. */
const OFFICIAL_ENDINGS = [
  'gov',
  'mil',
  'int',
  String.raw`(?:gov|gouv|gob|govt)\.[a-z]{2}`,
  String.raw`go\.(?:id|jp|ke|kr|th|tz|ug)`,
  String.raw`gc\.ca`,
  String.raw`nic\.in`,
  String.raw`gv\.at`,
  String.raw`admin\.ch`,
  String.raw`europa\.eu`,
];
const OFFICIAL_SUFFIX = new RegExp(String.raw`(?:^|\.)(?:${OFFICIAL_ENDINGS.join('|')})$`);
const OFFICIAL_SITES = listed(
  'un.org who.int worldbank.org imf.org oecd.org wto.org unesco.org unicef.org canada.ca',
);

/** Universities, by the end of the host (`.edu`, `ac.uk`), and scholarly publishers. */
const ACADEMIC_SUFFIX = /(?:^|\.)(?:edu|(?:edu|ac)\.[a-z]{2})$/;
const ACADEMIC_SITES = listed(
  'arxiv.org biorxiv.org medrxiv.org doi.org nature.com science.org sciencedirect.com',
  'springer.com wiley.com tandfonline.com jstor.org ieee.org acm.org plos.org pnas.org cell.com',
  'thelancet.com bmj.com nejm.org jamanetwork.com semanticscholar.org ssrn.com cambridge.org',
  'oup.com',
);

/** Encyclopedias, dictionaries, standards and documentation. */
const REFERENCE_SITES = listed(
  'wikipedia.org wikimedia.org wiktionary.org wikidata.org wikisource.org britannica.com',
  'merriam-webster.com developer.mozilla.org w3.org whatwg.org ietf.org rfc-editor.org',
  'unicode.org iso.org',
);
/** Documentation, by the first part of the host: `docs.python.org`, `developer.apple.com`. */
const REFERENCE_LABEL = /^(?:docs|developer|developers|learn)\./;

/** Sites where anyone can publish under another's name: never reference, whatever they're called. */
const USER_CONTENT_SITES = listed(
  'docs.google.com sites.google.com github.io gitbook.io notion.site readthedocs.io',
);

const NEWS_SITES = listed(
  'reuters.com apnews.com afp.com bbc.com bbc.co.uk theguardian.com nytimes.com',
  'washingtonpost.com wsj.com ft.com economist.com bloomberg.com npr.org pbs.org aljazeera.com',
  'cnn.com nbcnews.com cbsnews.com abcnews.go.com latimes.com usatoday.com politico.com',
  'axios.com time.com cnbc.com theatlantic.com newyorker.com scientificamerican.com',
  'newscientist.com theverge.com arstechnica.com wired.com techcrunch.com dw.com france24.com',
  'euronews.com lemonde.fr spiegel.de elpais.com corriere.it cbc.ca abc.net.au smh.com.au',
  'independent.co.uk telegraph.co.uk scmp.com straitstimes.com japantimes.co.jp nhk.or.jp',
  'asahi.com koreaherald.com thehindu.com indianexpress.com hindustantimes.com indiatimes.com',
  'ndtv.com livemint.com theprint.in scroll.in thewire.in business-standard.com',
  'deccanherald.com news18.com',
);

const FORUM_SITES = listed(
  'reddit.com stackoverflow.com stackexchange.com superuser.com serverfault.com askubuntu.com',
  'mathoverflow.net quora.com news.ycombinator.com',
);
/** Forums, by the first part of the host: `forum.example.com`, `community.example.com`. */
const FORUM_LABEL = /^(?:forum|forums|community|discuss|discourse|answers)\./;

const SOCIAL_SITES = listed(
  'twitter.com x.com facebook.com instagram.com threads.net tiktok.com youtube.com youtu.be',
  'linkedin.com pinterest.com tumblr.com bsky.app mastodon.social t.me vk.com weibo.com',
  'medium.com substack.com blogspot.com wordpress.com',
);

/** Whether `site`, or a site it is part of, is in `sites`: `en.wikipedia.org` is `wikipedia.org`. */
function listedIn(site: string, sites: ReadonlySet<string>): boolean {
  for (let host = site; host.includes('.'); host = host.slice(host.indexOf('.') + 1)) {
    if (sites.has(host)) return true;
  }
  return false;
}

/** The site of an address, or undefined when it isn't one. */
function siteOfAddress(address: string): string | undefined {
  const canonical = canonicalUrl(address);
  return canonical === undefined ? undefined : siteOf(canonical);
}

/** What kind of site an address is on, by its host alone. */
export function siteKind(address: string): SourceKind {
  const site = siteOfAddress(address);
  if (site === undefined) return 'other';
  if (OFFICIAL_SUFFIX.test(site) || listedIn(site, OFFICIAL_SITES)) return 'official';
  if (ACADEMIC_SUFFIX.test(site) || listedIn(site, ACADEMIC_SITES)) return 'academic';
  if (listedIn(site, USER_CONTENT_SITES)) return 'other';
  if (listedIn(site, REFERENCE_SITES) || REFERENCE_LABEL.test(site)) return 'reference';
  if (listedIn(site, NEWS_SITES)) return 'news';
  if (listedIn(site, FORUM_SITES) || FORUM_LABEL.test(site)) return 'forum';
  if (listedIn(site, SOCIAL_SITES)) return 'social';
  return 'other';
}

/** The parts of a host under a country's ending that belong to no one: `co.uk`, `net.au`. */
const SHARED_SECOND_LEVEL = listed(
  'ac co com edu go gob gouv gov govt ltd mil ne net nhs nic or org',
);

/**
 * The organization a site belongs to, near enough: `en.wikipedia.org` is `wikipedia.org`, and
 * `news.bbc.co.uk` is `bbc.co.uk`. Pages of one organization never count as agreeing.
 */
export function organizationOf(site: string): string {
  const labels = site.split('.');
  const last = labels.at(-1) ?? '';
  if (labels.length <= 2 || /^\d+$/.test(last) || site.includes(':')) return site;
  const second = labels.at(-2) ?? '';
  const underCountry = last.length === 2 && SHARED_SECOND_LEVEL.has(second);
  return labels.slice(underCountry ? -3 : -2).join('.');
}

/** How long a page's age takes to halve its recency, in days, by how fresh the question asks. */
const HALF_LIFE_DAYS: Readonly<Record<SearchFreshness | 'any', number>> = {
  day: 2,
  week: 7,
  month: 30,
  year: 180,
  any: 730,
};

const DAY_MS = 86_400_000;

/**
 * How recent a page is, from 1 (today) down to 0.25 (long ago). A page without a date counts as
 * neither, and less so when the question asks for recent news.
 */
export function recencyOf(
  publishedAt: string | undefined,
  now: number,
  freshness?: SearchFreshness,
): number {
  const time = publishedAt === undefined ? Number.NaN : Date.parse(publishedAt);
  if (!Number.isFinite(time)) return freshness === undefined ? 0.5 : 0.35;
  const ageDays = Math.max(0, (now - time) / DAY_MS);
  return 0.25 + 0.75 * 0.5 ** (ageDays / HALF_LIFE_DAYS[freshness ?? 'any']);
}

/** The first code point of each run of ten digits a page may write numbers in, beyond 0–9. */
const DIGIT_ZEROS = [
  0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50,
  0xed0, 0xf20, 0x1040, 0x17e0, 0x1810, 0xff10,
];

/** `text` with its digits written 0–9, whatever script they were in: "२०२७" is "2027". */
function asciiDigits(text: string): string {
  return text.replace(/(?![0-9])\p{Nd}/gu, (digit) => {
    const point = digit.codePointAt(0) ?? 0;
    const zero = DIGIT_ZEROS.find((start) => point >= start && point <= start + 9);
    return zero === undefined ? digit : String(point - zero);
  });
}

/** A number of two digits or more ("1,737.4" and the Indian "3,84,399" read without commas). */
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
/** A capitalized word inside a sentence, not starting one: a name. */
const NAME = /(?<![\p{L}\p{N}])(?<![.!?:;|\n•-]\s*)(?<!^\s*)\p{Lu}\p{Ll}{2,}/gu;
/** Facts read from one page at most: enough for agreement, without reading all of a long one. */
const MAX_FACTS = 4_000;

interface Facts {
  readonly numbers: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
}

/** The figures and names a page states: what another page can state too. */
function factsOf(text: string): Facts {
  const numbers = new Set<string>();
  const names = new Set<string>();
  for (const [match] of asciiDigits(text).matchAll(NUMBER)) {
    const number = match.replace(/,/g, '');
    if (number.replace('.', '').length >= 2) numbers.add(number);
    if (numbers.size >= MAX_FACTS) break;
  }
  for (const [match] of text.matchAll(NAME)) {
    names.add(match.toLowerCase());
    if (names.size >= MAX_FACTS) break;
  }
  return { numbers, names };
}

/** How many facts two sets share. */
function sharedCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let count = 0;
  for (const fact of small) if (large.has(fact)) count += 1;
  return count;
}

/** Two pages agree when they state two of the same figures, or one and three of the same names. */
function agree(a: Facts, b: Facts): boolean {
  const numbers = sharedCount(a.numbers, b.numbers);
  return numbers >= 2 || (numbers === 1 && sharedCount(a.names, b.names) >= 3);
}

export interface SourceToScore {
  /** The page's address, canonical (url.ts). */
  readonly url: string;
  /** What was read of it: its passages, or a search result's snippet. */
  readonly text: string;
  /** The day it says it was published, `YYYY-MM-DD`. */
  readonly publishedAt?: string | undefined;
}

export interface SourceScore {
  readonly url: string;
  readonly site: string;
  readonly kind: SourceKind;
  /** Other organizations' pages among the sources that agree with this one. */
  readonly agreeingSites: number;
  /** From 0 to 1: the kind of site, how recent it is and agreement, weighed together. */
  readonly score: number;
}

/**
 * Scores sources read for one question, in the order given. Agreement counts only between
 * organizations: when all the sources are from one, it counts as neither for nor against.
 */
export function scoreSources(
  sources: readonly SourceToScore[],
  options: { readonly now: number; readonly freshness?: SearchFreshness | undefined },
): SourceScore[] {
  const read = sources.map((source) => {
    const site = siteOfAddress(source.url) ?? '';
    return { source, site, organization: organizationOf(site), facts: factsOf(source.text) };
  });
  const organizations = new Set(read.map((entry) => entry.organization));
  return read.map(({ source, site, organization, facts }) => {
    const agreeing = new Set<string>();
    for (const other of read) {
      if (other.organization !== organization && agree(facts, other.facts)) {
        agreeing.add(other.organization);
      }
    }
    const kind = siteKind(source.url);
    const agreement = organizations.size < 2 ? 0.5 : 1 - 0.5 ** agreeing.size;
    const score =
      WEIGHTS.kind * SOURCE_KIND_TRUST[kind] +
      WEIGHTS.recency * recencyOf(source.publishedAt, options.now, options.freshness) +
      WEIGHTS.agreement * agreement;
    return {
      url: source.url,
      site,
      kind,
      agreeingSites: agreeing.size,
      score: Math.round(score * 1000) / 1000,
    };
  });
}
