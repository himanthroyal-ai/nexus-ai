import { z } from 'zod';
import { comparisonTerms } from '../rag/citations';
import { LEFT_OUT, shownContent } from '../rag/retrieval';
import { injectionSignals } from '../security';
import type { WebPage } from '../web/page';
import { cutTo, type SearchFreshness, type WebSearchResult } from '../web/search';
import { organizationOf, scoreSources, type SourceScore } from '../web/sources';
import { MAX_URL_LENGTH, urlKey } from '../web/url';
import { MAX_PLANNED_SEARCHES } from './plan';

/*
 * The pages of a research run (ARCHITECTURE §9, Research): what its searches found, merged by
 * address; which of them to read, best first, a page for each search in turn and from as many
 * organizations as there are; what is kept of each page read; and the passages, ranked across
 * all of them, that the answer is written from. A page's score orders pages and passages; it
 * never stands for the truth of what a page says.
 */

/** Pages the searches found that a run keeps, at most. */
export const MAX_FOUND = 24;
/** What a run keeps of a page it read, in characters: its passages most about the question. */
export const KEPT_PAGE_CHARS = 10_000;
/** A kept passage's text, at most, in characters (a page's passages run to about 3,200). */
const MAX_PASSAGE_CHARS = 4_000;
/** Passages kept of one page, at most. */
const MAX_KEPT = 24;

/** A line as the model is shown it: one line, or left out when it reads like instructions. */
function shownLine(text: string): { text: string; flagged: boolean } {
  const line = text.replace(/\s+/gu, ' ').trim();
  return injectionSignals(line).length > 0
    ? { text: LEFT_OUT, flagged: true }
    : { text: line, flagged: false };
}

// ── What the searches found ─────────────────────────────────────────────────────────────────

const HitSchema = z.object({
  /** The search, by its place in the plan. */
  search: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_PLANNED_SEARCHES - 1),
  /** The page's place in its results: 0 first. */
  rank: z.number().int().nonnegative().max(20),
});

/** A page a search found, as the run keeps it. */
export const FoundPageSchema = z.object({
  /** Canonical (url.ts). */
  url: z.string().min(1).max(MAX_URL_LENGTH),
  site: z.string().max(300),
  /** One line, as the model may be shown it. */
  title: z.string().max(300),
  /** The search's quote from it, as the model may be shown it. */
  snippet: z.string().max(1_000),
  publishedAt: z.string().max(10).optional(),
  /** Its title or quote read like instructions to an AI, and were left out. */
  flagged: z.boolean(),
  /** The searches that found it. */
  hits: z.array(HitSchema).min(1).max(MAX_PLANNED_SEARCHES),
  /**
   * How much its title and quote are about the question, by the reranker (0 to 1), once the
   * searches are done: absent when it didn't run.
   */
  relevance: z.number().min(0).max(1).optional(),
});
export type FoundPage = z.infer<typeof FoundPageSchema>;

/** A found page as the reranker reads it, to judge it before it is read: its title and quote. */
export function foundText(page: FoundPage): string {
  return cutTo(page.snippet === '' ? page.title : `${page.title} — ${page.snippet}`, 600);
}

/**
 * The pages found so far, with what one search found added: a page found before gains the
 * search's hit, and its quote if it had none. At most MAX_FOUND, the first found kept.
 */
export function withFound(
  found: readonly FoundPage[],
  results: readonly WebSearchResult[],
  search: number,
): FoundPage[] {
  const pages = [...found];
  const byKey = new Map(pages.map((page, index) => [urlKey(page.url), index]));
  results.forEach((result, rank) => {
    const key = urlKey(result.url);
    const title = shownLine(result.title);
    const snippet = shownLine(result.snippet);
    const index = byKey.get(key);
    const known = index === undefined ? undefined : pages[index];
    if (index !== undefined && known !== undefined) {
      if (known.hits.some((hit) => hit.search === search)) return;
      pages[index] = {
        ...known,
        ...(known.snippet === '' && {
          snippet: cutTo(snippet.text, 1_000),
          flagged: known.flagged || snippet.flagged,
        }),
        hits: [...known.hits, { search, rank: Math.min(rank, 20) }].slice(0, MAX_PLANNED_SEARCHES),
      };
      return;
    }
    if (pages.length >= MAX_FOUND) return;
    byKey.set(key, pages.length);
    pages.push({
      url: result.url,
      site: result.site,
      title: cutTo(title.text, 300),
      snippet: cutTo(snippet.text, 1_000),
      ...(result.publishedAt !== undefined && { publishedAt: result.publishedAt }),
      flagged: title.flagged || snippet.flagged,
      hits: [{ search, rank: Math.min(rank, 20) }],
    });
  });
  return pages;
}

// ── Which pages to read ─────────────────────────────────────────────────────────────────────

export interface ChooseOptions {
  /** Keys (`urlKey`) of the pages read or tried: never chosen again. */
  readonly tried: ReadonlySet<string>;
  /** Sites of the pages read: their organizations count as already heard. */
  readonly read: readonly string[];
  /** Pages wanted. */
  readonly count: number;
  readonly now: number;
  /** How fresh the plan asked for, at most: recency counts for more then. */
  readonly freshness?: SearchFreshness | undefined;
}

/** How much a page's place in its results counts, against its source's score. */
const RANK_WEIGHT = 0.5;
/**
 * With the reranker's view of the pages, how much each part counts: what the page is about
 * most, then its source, then its place, since some searches rank loosely (Wikipedia's put a
 * rugby club first for when Canberra became the capital, live, 2026-12-14).
 */
const JUDGED_WEIGHTS = { relevance: 0.5, source: 0.3, rank: 0.2 } as const;
/** What each search beyond the first that found a page adds. */
const MORE_SEARCHES_BONUS = 0.1;
/** The reranker's scores, from this up to 1, spread over 0 to 1 by their order of magnitude. */
const LEAST_RELEVANCE = 1e-4;

/** A reranker's score on 0 to 1: it gives most pages a small fraction, and tells them apart. */
function relevanceScore(relevance: number): number {
  const magnitude = Math.log10(Math.max(relevance, LEAST_RELEVANCE));
  return Math.min(1, Math.max(0, 1 - magnitude / Math.log10(LEAST_RELEVANCE)));
}

/**
 * A found page's worth to read: its best place in a search's results, its source, its reach,
 * and what the reranker made of it, when it ran.
 */
function readScore(page: FoundPage, source: SourceScore | undefined): number {
  const best = Math.min(...page.hits.map((hit) => hit.rank));
  const rank = 1 / (1 + 0.5 * best);
  const searches = new Set(page.hits.map((hit) => hit.search)).size;
  const base =
    page.relevance === undefined
      ? RANK_WEIGHT * rank + (1 - RANK_WEIGHT) * (source?.score ?? 0)
      : JUDGED_WEIGHTS.relevance * relevanceScore(page.relevance) +
        JUDGED_WEIGHTS.source * (source?.score ?? 0) +
        JUDGED_WEIGHTS.rank * rank;
  return base + MORE_SEARCHES_BONUS * (searches - 1) - (page.flagged ? 0.25 : 0);
}

/** Pages one organization gives, at most, in each pass: one, then two, then any. */
const ORGANIZATION_CAPS = [1, 2, Number.POSITIVE_INFINITY] as const;

/**
 * The pages to read next, best first, from organizations not heard yet; then a second from
 * one; then any. Without the reranker's view, each search's best page in turn, and a page from
 * every search before a second from any, so every part of the question gets a page. With it,
 * the best of all the searches found, since it judged each page against the question and all
 * the plan's searches: a search that found nothing about them gives nothing. One site answers
 * alone only when it is all the searches found.
 */
export function pagesToRead(found: readonly FoundPage[], options: ChooseOptions): FoundPage[] {
  if (options.count <= 0 || found.length === 0) return [];
  const sources = scoreSources(
    found.map((page) => ({
      url: page.url,
      text: `${page.title}\n${page.snippet}`,
      publishedAt: page.publishedAt,
    })),
    { now: options.now, freshness: options.freshness },
  );
  const scored = found.map((page, index) => ({
    page,
    key: urlKey(page.url),
    organization: organizationOf(page.site),
    score: readScore(page, sources[index]),
  }));
  const best = (a: (typeof scored)[number], b: (typeof scored)[number]) => b.score - a.score;
  const judged = found.every((page) => page.relevance !== undefined);
  const searches = Math.max(...found.flatMap((page) => page.hits.map((hit) => hit.search))) + 1;
  const lists = judged
    ? [[...scored].sort(best)]
    : Array.from({ length: searches }, (_, search) =>
        scored.filter((entry) => entry.page.hits.some((hit) => hit.search === search)).sort(best),
      );
  const heard = new Map<string, number>();
  for (const site of options.read) {
    const organization = organizationOf(site);
    heard.set(organization, (heard.get(organization) ?? 0) + 1);
  }
  const chosen: (typeof scored)[number][] = [];
  const taken = new Set(options.tried);
  const given = lists.map(() => 0);
  // Each round gives every list one page more: from an organization not heard yet if it can.
  for (let round = 1, added = true; added && chosen.length < options.count; round += 1) {
    added = false;
    for (const cap of ORGANIZATION_CAPS) {
      for (const [index, list] of lists.entries()) {
        if (chosen.length >= options.count) break;
        if ((given[index] ?? 0) >= round) continue;
        const next = list.find(
          (entry) => !taken.has(entry.key) && (heard.get(entry.organization) ?? 0) < cap,
        );
        if (next === undefined) continue;
        chosen.push(next);
        taken.add(next.key);
        heard.set(next.organization, (heard.get(next.organization) ?? 0) + 1);
        given[index] = (given[index] ?? 0) + 1;
        added = true;
      }
    }
  }
  return chosen.map((entry) => entry.page);
}

// ── What is kept of a page read ─────────────────────────────────────────────────────────────

const KeptPassageSchema = z.object({
  ordinal: z.number().int().nonnegative(),
  /** Its section, as the model may be shown it. */
  heading: z.string().max(300).nullable(),
  /** As the model may be shown it: paragraphs that read like instructions left out. */
  text: z.string().max(MAX_PASSAGE_CHARS),
  flagged: z.boolean(),
});
export type KeptPassage = z.infer<typeof KeptPassageSchema>;

/** A page the run read: what it said of itself, and its passages most about the question. */
export const ReadPageSchema = z.object({
  /** The address read: a found page's, or one the user wrote. */
  requested: z.string().min(1).max(MAX_URL_LENGTH),
  /** Where its text came from, after redirects. */
  url: z.string().min(1).max(MAX_URL_LENGTH),
  site: z.string().max(300),
  title: z.string().max(300),
  publishedAt: z.string().max(10).optional(),
  language: z.string().max(8).nullable(),
  /** In the page's order. */
  passages: z.array(KeptPassageSchema).max(MAX_KEPT),
  /** Passages it has in all. */
  total: z.number().int().nonnegative(),
  /** The page was long: only its start was read. */
  truncated: z.boolean(),
});
export type ReadPage = z.infer<typeof ReadPageSchema>;

/** Terms a text shares with the question, each weighed by how few passages hold it. */
function relevance(
  terms: ReadonlySet<string>,
  wanted: ReadonlySet<string>,
  weight: (term: string) => number,
): number {
  let score = 0;
  for (const term of wanted) if (terms.has(term)) score += weight(term);
  return score;
}

/** How rare a term is among `sets`: log(1 + n / holding). */
function rarity(sets: readonly ReadonlySet<string>[]): (term: string) => number {
  const holding = new Map<string, number>();
  for (const set of sets) {
    for (const term of set) holding.set(term, (holding.get(term) ?? 0) + 1);
  }
  return (term) => {
    const count = holding.get(term) ?? 0;
    return count === 0 ? 0 : Math.log(1 + sets.length / count);
  };
}

/**
 * What a run keeps of a page it read: its opening passage, then those most about `wanted` (the
 * question's terms and the plan's), until KEPT_PAGE_CHARS; passages that read like instructions
 * last. Each is kept as the model may be shown it.
 */
export function keptPage(
  requested: string,
  page: WebPage,
  wanted: ReadonlySet<string>,
  /** The search's title for it, if a search found it: often the tidier one. */
  foundTitle?: string,
): ReadPage {
  const title =
    foundTitle !== undefined && foundTitle !== '' && foundTitle !== LEFT_OUT
      ? { text: foundTitle, flagged: false }
      : shownLine(page.title);
  const all = page.passages.map((passage) => {
    const flagged = injectionSignals(passage.content).length > 0;
    const heading = passage.headingPath === null ? null : shownLine(passage.headingPath);
    const text = cutTo(shownContent({ content: passage.content, flagged }), MAX_PASSAGE_CHARS);
    return {
      ordinal: passage.ordinal,
      heading: heading === null || heading.text === '' ? null : cutTo(heading.text, 300),
      text,
      flagged: flagged || heading?.flagged === true,
    };
  });
  const terms = all.map((passage) => comparisonTerms(`${passage.heading ?? ''}\n${passage.text}`));
  const weight = rarity(terms);
  const scores = terms.map((set) => relevance(set, wanted, weight));
  const order = all
    .map((_, index) => index)
    .sort(
      (a, b) =>
        Number(all[a]?.flagged) - Number(all[b]?.flagged) ||
        // The opening passage first: on most pages it says what the page is about.
        Number(b === 0) - Number(a === 0) ||
        (scores[b] ?? 0) - (scores[a] ?? 0) ||
        a - b,
    );
  const kept: KeptPassage[] = [];
  let used = 0;
  for (const index of order) {
    const passage = all[index];
    if (passage === undefined || kept.length >= MAX_KEPT) continue;
    const cost = passage.text.length + (passage.heading?.length ?? 0);
    if (used + cost > KEPT_PAGE_CHARS) continue;
    kept.push(passage);
    used += cost;
  }
  kept.sort((a, b) => a.ordinal - b.ordinal);
  return {
    requested,
    url: page.url,
    site: page.site,
    title: cutTo(title.flagged ? page.site : title.text, 300),
    ...(page.publishedAt !== undefined && { publishedAt: page.publishedAt }),
    language: page.language,
    passages: kept,
    total: page.passages.length,
    truncated: page.truncated,
  };
}

// ── The passages the answer is written from ─────────────────────────────────────────────────

/** A kept passage that may go to the answer: its page, and how well its words match. */
export interface Candidate {
  /** The page, by its place among those read. */
  readonly page: number;
  readonly passage: KeptPassage;
  /** Its terms' match with the question's, each weighed by rarity across all pages. */
  readonly words: number;
}

/** Every kept passage of the pages read, with how well its words match `wanted`. */
export function evidenceCandidates(
  pages: readonly ReadPage[],
  wanted: ReadonlySet<string>,
): Candidate[] {
  const all = pages.flatMap((page, index) =>
    page.passages.map((passage) => ({ page: index, passage })),
  );
  const terms = all.map(({ passage }) =>
    comparisonTerms(`${passage.heading ?? ''}\n${passage.text}`),
  );
  const weight = rarity(terms);
  return all.map((entry, index) => ({
    ...entry,
    words: relevance(terms[index] ?? new Set(), wanted, weight),
  }));
}

/** Below this, the reranker can't tell passages apart (DOCUMENT_RETRIEVAL.rerankNoise). */
const RERANK_NOISE = 0.001;
/** Passages the answer is given from one page, at most, so others are heard too. */
const MAX_PER_PAGE = 5;
/** Sources the answer is given, at most. */
export const MAX_SOURCES = 8;

/** A source the answer is given: a page read, with passages, or a found page's quote alone. */
export type EvidenceSource =
  | { readonly kind: 'read'; readonly page: ReadPage; readonly passages: readonly KeptPassage[] }
  | { readonly kind: 'found'; readonly page: FoundPage };

export interface EvidenceOptions {
  readonly pages: readonly ReadPage[];
  readonly candidates: readonly Candidate[];
  /**
   * The reranker's score of each candidate, in their order: absent when it didn't run, and
   * undefined for a candidate it wasn't given.
   */
  readonly rerank?: readonly (number | undefined)[] | undefined;
  /** Found pages not read, best first: their quotes fill in when few pages could be read. */
  readonly unread: readonly FoundPage[];
  /** The room the sources have, in characters, their headers and gaps counted. */
  readonly roomChars: number;
  readonly now: number;
  readonly freshness?: SearchFreshness | undefined;
}

/** What a source's header takes: "[12] Title · site · published 2026-04-24", its address. */
export function headerChars(page: {
  readonly title: string;
  readonly site: string;
  readonly url: string;
}): number {
  return page.title.length + page.site.length + page.url.length + 40;
}

/** A passage's characters as the sources show it: its section line, and the gap before it. */
function passageChars(passage: KeptPassage): number {
  return passage.text.length + (passage.heading === null ? 0 : passage.heading.length + 12) + 4;
}

/**
 * The sources the answer is written from, best first, fitted to `roomChars`. Passages are
 * ranked across all the pages read: by the reranker where it can tell them apart, by their
 * words elsewhere, and each weighed by its page's source score (kind of site, recency,
 * agreement with other organizations). Each page with a passage about the question gives its
 * best one first; then the best of the rest, at most MAX_PER_PAGE a page. When fewer than two
 * pages give passages, the quotes of pages found but not read fill in.
 */
export function researchEvidence(options: EvidenceOptions): EvidenceSource[] {
  const { pages, candidates, rerank } = options;
  const sources = scoreSources(
    pages.map((page) => ({
      url: page.url,
      text: page.passages.map((passage) => passage.text).join('\n'),
      publishedAt: page.publishedAt,
    })),
    { now: options.now, freshness: options.freshness },
  );
  const factor = (page: number) => 0.5 + 0.5 * (sources[page]?.score ?? 0);
  const ranked = candidates
    .map((candidate, index) => {
      const reranked = rerank?.[index];
      const sure = reranked !== undefined && reranked >= RERANK_NOISE;
      return {
        candidate,
        index,
        sure,
        score: (sure ? reranked : candidate.words) * factor(candidate.page),
      };
    })
    .filter(({ candidate, sure }) => sure || candidate.words > 0)
    .sort(
      (a, b) =>
        Number(a.candidate.passage.flagged) - Number(b.candidate.passage.flagged) ||
        Number(b.sure) - Number(a.sure) ||
        b.score - a.score ||
        a.index - b.index,
    );
  // Nothing matched the question's words, and the reranker didn't run: a question in another
  // language than its pages, say. Each page's opening passage stands in, best source first.
  const order =
    ranked.length > 0
      ? ranked.map(({ candidate }) => candidate)
      : pages
          .map((_, page) => page)
          .sort((a, b) => factor(b) - factor(a) || a - b)
          .flatMap((page) => candidates.filter((candidate) => candidate.page === page).slice(0, 1));

  const chosen = new Map<number, KeptPassage[]>();
  const pageOrder: number[] = [];
  let used = 0;
  const take = (candidate: Candidate): boolean => {
    const page = pages[candidate.page];
    if (page === undefined) return false;
    const held = chosen.get(candidate.page);
    if (held !== undefined && held.length >= MAX_PER_PAGE) return false;
    if (held === undefined && pageOrder.length >= MAX_SOURCES) return false;
    const cost = passageChars(candidate.passage) + (held === undefined ? headerChars(page) : 0);
    if (used + cost > options.roomChars) return false;
    used += cost;
    if (held === undefined) {
      chosen.set(candidate.page, [candidate.passage]);
      pageOrder.push(candidate.page);
    } else {
      held.push(candidate.passage);
    }
    return true;
  };
  // Each page's best passage first, so every page about the question is heard; then the rest.
  const firsts = new Set<Candidate>();
  for (const candidate of order) {
    if (!chosen.has(candidate.page) && take(candidate)) firsts.add(candidate);
  }
  for (const candidate of order) if (!firsts.has(candidate)) take(candidate);

  const evidence: EvidenceSource[] = pageOrder.flatMap((index): EvidenceSource[] => {
    const page = pages[index];
    const passages = chosen.get(index);
    if (page === undefined || passages === undefined) return [];
    return [{ kind: 'read', page, passages: [...passages].sort((a, b) => a.ordinal - b.ordinal) }];
  });
  if (evidence.length < 2) {
    for (const page of options.unread) {
      if (evidence.length >= MAX_SOURCES) break;
      if (page.snippet === '' || page.snippet === LEFT_OUT) continue;
      const cost = headerChars(page) + page.snippet.length + 4;
      if (used + cost > options.roomChars) continue;
      used += cost;
      evidence.push({ kind: 'found', page });
    }
  }
  return evidence;
}
