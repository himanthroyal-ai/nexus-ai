import type { Check } from '@nexus/shared';
import { graphemes } from '../conversation/text';
import { detectLanguage } from './language';
import type { RankedPassage, RetrievalOutcome } from './retrieval';

/**
 * Checking an answer's citations (ARCHITECTURE §9, the citation validator). Every `[n]` must
 * name a passage the answer's prompt really held: marks for any other number are taken out.
 * Then each claim, the words a mark ends, is checked against the passages it cites: its
 * numbers must all be there, and most of its words. That is a word check, not understanding:
 * it catches invented figures and claims the passage doesn't mention, not a reversed meaning.
 * Words can't be compared across languages: a citation whose source is in another language
 * than the answer is not checked (null), unless its numbers are wrong, which shows whatever
 * the language.
 */

/** A numbered source, as the answer's prompt held it. */
export interface CitableSource {
  readonly n: number;
  readonly title: string;
  readonly content: string;
  readonly headingPath: string | null;
  readonly pageStart: number | null;
  readonly pageEnd: number | null;
  /** Its document's language (ISO 639-1) when known; otherwise it is judged from its text. */
  readonly language?: string | null | undefined;
}

/** A source the answer cites. */
export interface CheckedCitation {
  readonly n: number;
  /**
   * true: every claim that cites it is found in its passages. false: one isn't, or has a
   * number they don't hold. null: not checked, as the source is in another language than
   * the answer and its words can't be compared; its numbers were, and are all there.
   */
  readonly verified: boolean | null;
  /** The sentence of the passage most like what the answer said with it, cut short. */
  readonly quote: string;
}

export interface CitationReport {
  /** The answer, without the marks that matched no source. */
  readonly text: string;
  /** The numbers taken out, each once, in the order they first appeared. */
  readonly invented: readonly number[];
  /** The sources the answer cites, by number. */
  readonly citations: readonly CheckedCitation[];
}

export const CITATION_CHECK = {
  /** A claim is found in its passages when this share of its words is. */
  minWordShare: 0.5,
  /** For text written without spaces (Chinese, Japanese), compared two characters at a time. */
  minPairShare: 0.4,
  /** The longest quote kept with a citation. */
  quoteChars: 300,
  /** A range such as [1-3] is read when it spans at most this many sources. */
  maxRange: 10,
} as const;

// ── Finding the marks ───────────────────────────────────────────────────────────────────────
/**
 * `[1]`, `[1, 2]`, `[1-3]`, and the same in full-width brackets, with or without the `†` tail
 * some models add (`【1†L4-L9】`); not a link's `[1](…)`.
 */
const NUMBERS = String.raw`\s*\d{1,3}(?:\s*[-–]\s*\d{1,3})?`;
const MARK = new RegExp(
  String.raw`[\[［【](${NUMBERS}(?:\s*[,，]${NUMBERS})*\s*)(?:†[^\]］】\n]{0,60})?[\]］】](?![(:])`,
  'gu',
);

interface Mark {
  readonly start: number;
  readonly end: number;
  readonly numbers: readonly number[];
}

/** The numbers a mark names, in order, each once. */
function markNumbers(inside: string): number[] {
  const numbers: number[] = [];
  for (const item of inside.split(/[,，]/)) {
    const [from, to] = item.split(/[-–]/).map((part) => Number.parseInt(part.trim(), 10));
    if (from === undefined || Number.isNaN(from)) continue;
    const last = to === undefined || Number.isNaN(to) ? from : to;
    if (last < from || last - from >= CITATION_CHECK.maxRange) {
      numbers.push(from, last);
      continue;
    }
    for (let n = from; n <= last; n += 1) numbers.push(n);
  }
  return [...new Set(numbers)];
}

/**
 * The text with its code blanked out, at the same offsets: fenced blocks and inline code spans.
 * `arr[1]` in code is never a citation, and code is never checked against a passage.
 */
export function maskCode(text: string): string {
  // UTF-16 units, as regular expressions count offsets.
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let index = from; index < to; index += 1) if (out[index] !== '\n') out[index] = ' ';
  };
  // Fenced blocks: a line opening with ``` or ~~~, to a line closing with the same, or the end.
  let fence: { char: string; length: number; start: number } | undefined;
  let offset = 0;
  const fenced: [number, number][] = [];
  for (const line of text.split('\n')) {
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (
        opening?.[0] === fence.char &&
        opening.length >= fence.length &&
        /^ {0,3}(?:`+|~+)\s*$/.test(line)
      ) {
        fenced.push([fence.start, offset + line.length]);
        fence = undefined;
      }
    } else if (opening) {
      fence = { char: opening[0] ?? '`', length: opening.length, start: offset };
    }
    offset += line.length + 1;
  }
  if (fence) fenced.push([fence.start, text.length]);
  for (const [from, to] of fenced) blank(from, to);
  // Inline spans, outside the blocks: a run of backticks to the next run as long.
  const rest = out.join('');
  for (const span of rest.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
    blank(span.index, span.index + span[0].length);
  }
  return out.join('');
}

function findMarks(text: string): Mark[] {
  const masked = maskCode(text);
  return [...masked.matchAll(MARK)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    numbers: markNumbers(match[1] ?? ''),
  }));
}

/**
 * The answer without the numbers no source has, and each mark written one way: `【1】`, `[1, 2]`
 * and `[1-2]` become `[1]` and `[1][2]`, as the prompt asks. A mark that names no source goes.
 */
function rewriteMarks(answer: string, known: ReadonlySet<number>) {
  const invented: number[] = [];
  let text = answer;
  for (const mark of findMarks(answer).reverse()) {
    const valid = mark.numbers.filter((n) => known.has(n));
    invented.unshift(...mark.numbers.filter((n) => !known.has(n)));
    let { start } = mark;
    const replacement = valid.map((n) => `[${String(n)}]`).join('');
    if (valid.length === 0) {
      // "costs 5 [9]." becomes "costs 5.": the space before the mark goes with it.
      const after = text[mark.end];
      if (
        text[start - 1] === ' ' &&
        (after === undefined || /[\s.,;:!?)\]、。，！？]/u.test(after))
      ) {
        start -= 1;
      }
    }
    text = text.slice(0, start) + replacement + text.slice(mark.end);
  }
  return { text, invented: [...new Set(invented)] };
}

// ── Claims ──────────────────────────────────────────────────────────────────────────────────
interface Claim {
  readonly text: string;
  readonly cites: readonly number[];
}

const TERMINATOR = /[.!?。！？]/u;

/**
 * Each claim and the sources it cites: the words since the sentence began (or since the mark
 * before, within a sentence) up to a mark, or a run of marks.
 */
function claimsOf(text: string): Claim[] {
  const masked = maskCode(text);
  const marks = findMarks(text);
  const claims: Claim[] = [];
  let index = 0;
  let previousEnd = 0;
  while (index < marks.length) {
    const first = marks[index];
    if (!first) break;
    // Marks with only spaces between them cite together: "[1][2]", "[1] [3]".
    const cites = [...first.numbers];
    let last = first;
    while (index + 1 < marks.length) {
      const next = marks[index + 1];
      if (!next || masked.slice(last.end, next.start).trim() !== '') break;
      cites.push(...next.numbers);
      last = next;
      index += 1;
    }
    // A sentence's own full stop may come before its mark: "costs 5. [1]".
    let end = first.start;
    while (end > previousEnd && /\s/u.test(masked[end - 1] ?? '')) end -= 1;
    if (end > previousEnd && TERMINATOR.test(masked[end - 1] ?? '')) end -= 1;
    let start = end;
    while (start > previousEnd) {
      const char = masked[start - 1] ?? '';
      if (char === '\n') break;
      if (TERMINATOR.test(char) && /\s/u.test(masked[start] ?? '')) break;
      start -= 1;
    }
    claims.push({ text: masked.slice(start, end), cites: [...new Set(cites)] });
    previousEnd = last.end;
    index += 1;
  }
  return claims;
}

// ── Terms: words, character pairs and numbers ───────────────────────────────────────────────
/** Words that don't say what a claim is about, nor how an answer frames it. */
const STOPWORDS = new Set(
  (
    'a about above after again all also am an and any are as at be because been before being ' +
    'below between both but by can cannot could did do does doing down during each either few ' +
    'for from further had has have having he her here hers him his how i if in into is it its ' +
    'just may me might more most must my neither no nor not now of off on once only or other ' +
    'our ours out over own per same shall she should so some such than that the their theirs ' +
    'them then there these they this those through to too under until up upon us very was we ' +
    'were what when where which while who whom why will with without would yes yet you your ' +
    'yours according say says said state states stated mention mentions mentioned note notes ' +
    'noted explain explains explained document documents passage passages source sources ' +
    'file section page pages however therefore dont doesnt didnt isnt arent wasnt werent ' +
    'cant couldnt wont wouldnt shouldnt ' +
    // Hindi
    'है हैं था थे की का के को में से पर और या भी यह वह ये वे कि एक इस उस लिए तो ही नहीं'
  ).split(' '),
);

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  thousand: 1000,
};

const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CHINESE_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** 九十 is 90, 二十一 is 21, 十八 is 18, 一千二百 is 1200. */
export function chineseNumber(text: string): number | undefined {
  let total = 0;
  let section = 0;
  let digit: number | undefined;
  for (const char of text) {
    const value = CHINESE_DIGITS[char];
    const unit = CHINESE_UNITS[char];
    if (value !== undefined) {
      digit = value;
    } else if (unit === 10000) {
      total += (section + (digit ?? 0)) * unit;
      section = 0;
      digit = undefined;
    } else if (unit !== undefined) {
      section += (digit ?? 1) * unit;
      digit = undefined;
    } else {
      return undefined;
    }
  }
  return total + section + (digit ?? 0);
}

const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const CHINESE_NUMBER = /[零〇一二两三四五六七八九十百千万]{1,8}/gu;
/** A 12-hour clock time: 2 pm, 2:00 pm, 2 p.m. (the text is lowercased first). */
const TWELVE_HOUR_TIME = /(?<![\d.:,])(1[0-2]|0?[1-9])(?::([0-5]\d))?\s?([ap])\.?m\b\.?/gu;

interface Terms {
  readonly words: readonly string[];
  readonly pairs: readonly string[];
  readonly numbers: readonly string[];
}

function canonicalNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** A light stem, so "borrowed" finds "borrow" and "fees" finds "fee". */
function stem(word: string): string {
  for (const [suffix, replacement] of [
    ['ies', 'y'],
    ['ing', ''],
    ['ed', ''],
    ['es', ''],
    ['s', ''],
    ['ly', ''],
  ] as const) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return word.slice(0, word.length - suffix.length) + replacement;
    }
  }
  return word;
}

function termsOf(raw: string): Terms {
  let text = raw.normalize('NFKC').toLowerCase();
  const numbers: string[] = [];
  const pairs: string[] = [];
  // Chinese numerals, then runs of Chinese and Japanese characters, compared by pairs.
  text = text.replace(CHINESE_NUMBER, (run) => {
    const value = chineseNumber(run);
    if (value !== undefined && run !== '一') numbers.push(canonicalNumber(value));
    return run;
  });
  text = text.replace(CJK_RUN, (run) => {
    // Chinese and Japanese characters never combine: each code point is one character.
    const chars = Array.from(run);
    if (chars.length === 1) pairs.push(run);
    for (let index = 0; index + 1 < chars.length; index += 1) {
      pairs.push(`${chars[index] ?? ''}${chars[index + 1] ?? ''}`);
    }
    return ' ';
  });
  // A 12-hour clock time as its 24-hour one: 2:00 pm is 14:00, as a timetable writes it.
  text = text.replace(TWELVE_HOUR_TIME, (_time, hours: string, minutes?: string, half?: string) => {
    const hour = (Number(hours) % 12) + (half === 'p' ? 12 : 0);
    return minutes === undefined ? `${hour}` : `${hour}:${minutes}`;
  });
  // Numbers as written: 1,200 is 1200, 9:00 is 9 and 0, 3.5 stays 3.5.
  text = text.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (written) => {
    numbers.push(canonicalNumber(Number.parseFloat(written.replaceAll(',', ''))));
    return ' ';
  });
  const words: string[] = [];
  for (const word of text.match(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu) ?? []) {
    const parts = word.split('-');
    const tens = NUMBER_WORDS[parts[0] ?? ''];
    const units = NUMBER_WORDS[parts[1] ?? ''];
    if (parts.length === 2 && tens !== undefined && units !== undefined && tens >= 20) {
      numbers.push(canonicalNumber(tens + units));
      continue;
    }
    const value = NUMBER_WORDS[word];
    if (value !== undefined) {
      numbers.push(canonicalNumber(value));
      continue;
    }
    const clean = word.replace(/['’]s$/u, '').replace(/['’-]/gu, '');
    if (STOPWORDS.has(clean)) continue;
    if (/^[a-z]+$/.test(clean) ? clean.length < 3 : clean.length < 2) continue;
    words.push(clean);
  }
  return { words, pairs, numbers };
}

/**
 * The terms a text is compared by, as a set: its words' stems, its character pairs (Chinese,
 * Japanese) and its numbers. For finding which passages a few words are about (agent/web.ts).
 */
export function comparisonTerms(text: string): Set<string> {
  const terms = termsOf(text);
  return new Set([
    ...terms.words.map(stem),
    ...terms.pairs,
    ...terms.numbers.map((number) => `#${number}`),
  ]);
}

/** What a claim may be checked against: its passages' text, titles, headings and pages. */
class Evidence {
  readonly words = new Set<string>();
  readonly stems = new Set<string>();
  readonly byPrefix = new Map<string, string[]>();
  readonly pairs = new Set<string>();
  readonly numbers = new Set<string>();

  constructor(sources: readonly CitableSource[]) {
    for (const source of sources) {
      const terms = termsOf(`${source.title}\n${source.headingPath ?? ''}\n${source.content}`);
      for (const word of terms.words) this.addWord(word);
      for (const pair of terms.pairs) this.pairs.add(pair);
      for (const number of terms.numbers) this.numbers.add(number);
      for (const page of [source.pageStart, source.pageEnd]) {
        if (page !== null) this.numbers.add(String(page));
      }
    }
  }

  private addWord(word: string): void {
    if (this.words.has(word)) return;
    this.words.add(word);
    this.stems.add(stem(word));
    const key = word.slice(0, 4);
    const list = this.byPrefix.get(key);
    if (list) list.push(word);
    else this.byPrefix.set(key, [word]);
  }

  /** The word, a form of it ("fees", "borrowing"), or a word sharing most of its start. */
  has(word: string): boolean {
    if (this.words.has(word) || this.stems.has(stem(word))) return true;
    if (word.length < 4) return false;
    for (const other of this.byPrefix.get(word.slice(0, 4)) ?? []) {
      let shared = 0;
      while (shared < word.length && word[shared] === other[shared]) shared += 1;
      if (shared >= Math.max(4, Math.min(word.length, other.length) - 3)) return true;
    }
    return false;
  }
}

/** Whether the passages hold the claim: all its numbers, and most of its words. */
function supports(claim: Terms, evidence: Evidence): boolean {
  if (claim.words.length + claim.pairs.length + claim.numbers.length < 2) return false;
  if (!claim.numbers.every((number) => evidence.numbers.has(number))) return false;
  const share = (found: number, total: number) => (total === 0 ? 1 : found / total);
  const words = share(claim.words.filter((word) => evidence.has(word)).length, claim.words.length);
  const pairs = share(
    claim.pairs.filter((pair) => evidence.pairs.has(pair)).length,
    claim.pairs.length,
  );
  return words >= CITATION_CHECK.minWordShare && pairs >= CITATION_CHECK.minPairShare;
}

// ── Quotes ──────────────────────────────────────────────────────────────────────────────────
function sentencesOf(content: string): string[] {
  return content
    .split(/(?<=[.!?。！？])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '' && !/^[#|>\-*\s]*$/.test(sentence));
}

/** Text cut to `max` characters at a word, with an ellipsis, never inside a character. */
function cut(text: string, max: number): string {
  const chars = graphemes(text);
  if (chars.length <= max) return text;
  const part = chars.slice(0, max - 1).join('');
  const space = part.lastIndexOf(' ');
  return `${(space > max / 2 ? part.slice(0, space) : part).trimEnd()}…`;
}

/** The sentence of the source most like the claims that cite it. */
function quoteFor(source: CitableSource, claims: readonly Terms[]): string {
  const sentences = sentencesOf(source.content);
  let best = sentences[0] ?? source.content.trim();
  let bestScore = 0;
  for (const sentence of sentences) {
    const evidence = new Evidence([{ ...source, title: '', headingPath: null, content: sentence }]);
    let score = 0;
    for (const claim of claims) {
      score += claim.words.filter((word) => evidence.has(word)).length;
      score += claim.pairs.filter((pair) => evidence.pairs.has(pair)).length;
      score += 2 * claim.numbers.filter((number) => evidence.numbers.has(number)).length;
    }
    if (score > bestScore) {
      best = sentence;
      bestScore = score;
    }
  }
  return cut(best, CITATION_CHECK.quoteChars);
}

/**
 * Checks an answer's citations against the sources its prompt held: removes the marks no
 * source matches, then checks each cited source against the claims that cite it.
 */
export function checkCitations(answer: string, sources: readonly CitableSource[]): CitationReport {
  const byNumber = new Map(sources.map((source) => [source.n, source]));
  const { text, invented } = rewriteMarks(answer, new Set(byNumber.keys()));
  const claims = claimsOf(text).map((claim) => ({
    ...claim,
    terms: termsOf(claim.text),
    evidence: new Evidence(claim.cites.flatMap((m) => byNumber.get(m) ?? [])),
  }));
  const answerLanguage = detectLanguage(maskCode(text)).language;

  const cited = [...new Set(claims.flatMap((claim) => claim.cites))].sort((a, b) => a - b);
  const citations = cited.flatMap((n): CheckedCitation[] => {
    const source = byNumber.get(n);
    if (!source) return [];
    const own = claims.filter((claim) => claim.cites.includes(n));
    const found = own.every((claim) => supports(claim.terms, claim.evidence));
    const numbersFound = own.every((claim) =>
      claim.terms.numbers.every((number) => claim.evidence.numbers.has(number)),
    );
    const elsewhere = otherLanguage(
      source,
      answerLanguage,
      own.map((claim) => claim.text).join(' '),
    );
    return [
      {
        n,
        verified: found ? true : elsewhere && numbersFound ? null : false,
        quote: quoteFor(
          source,
          own.map((claim) => claim.terms),
        ),
      },
    ];
  });
  return { text, invented, citations };
}

/** The writing system most of a text's letters are in, or null when it has none. */
function mainScript(text: string): string | null {
  const counts = new Map<string, number>();
  for (const character of text) {
    const script = WRITING_SYSTEMS.find((pattern) => pattern.test(character));
    if (script) counts.set(script.source, (counts.get(script.source) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [script, count] of counts) {
    if (best === null || count > (counts.get(best) ?? 0)) best = script;
  }
  return best;
}

/** Scripts that tell languages apart; Chinese and Japanese share Han, and are compared so. */
const WRITING_SYSTEMS = [
  /\p{Script=Latin}/u,
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  /\p{Script=Hangul}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Arabic}/u,
  /\p{Script=Hebrew}/u,
  /\p{Script=Devanagari}/u,
  /\p{Script=Bengali}/u,
  /\p{Script=Tamil}/u,
  /\p{Script=Telugu}/u,
  /\p{Script=Thai}/u,
];

/**
 * The source is in another language than the answer: their languages are known and differ,
 * or the claims citing it are written in another script than the source.
 */
function otherLanguage(
  source: CitableSource,
  answerLanguage: string | null,
  claims: string,
): boolean {
  const sourceLanguage = source.language ?? detectLanguage(source.content).language;
  if (answerLanguage !== null && sourceLanguage !== null && answerLanguage !== sourceLanguage) {
    return true;
  }
  const claimScript = mainScript(claims);
  const sourceScript = mainScript(source.content);
  return claimScript !== null && sourceScript !== null && claimScript !== sourceScript;
}

// ── What the trust strip shows ──────────────────────────────────────────────────────────────
function count(n: number, one: string, many = `${one}s`): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/**
 * What the server checked about an answer from documents or web pages, for the trust strip
 * (UI_DESIGN): only facts it computed.
 */
export function documentChecks(input: {
  /** What searching the documents came to; absent when Docs was off. */
  readonly outcome?: RetrievalOutcome | undefined;
  /** The passages the answer could cite: its prompt's, and the web pages its run found. */
  readonly passages: readonly RankedPassage[];
  readonly report: CitationReport;
  /** The documents were searched by their words only: the message couldn't be embedded. */
  readonly wordsOnly?: boolean;
}): Check[] {
  const { outcome, report } = input;
  const passages = input.passages.filter((passage) => passage.web === undefined);
  const pages = input.passages.filter((passage) => passage.web !== undefined);
  // Citing a web page cites what was read of it: a source, not one passage.
  const source = pages.length > 0 ? 'source' : 'passage';
  const checks: Check[] = [];
  if (input.wordsOnly === true && outcome !== undefined && outcome !== 'unavailable') {
    checks.push({
      id: 'search',
      label: 'Searched by words only: the search by meaning was unavailable',
      status: 'warn',
    });
  }
  if (passages.length > 0) {
    const documents = new Set(passages.map((passage) => passage.documentId)).size;
    checks.push({
      id: 'sources',
      label: `${count(passages.length, 'passage')} from ${count(documents, 'document')}`,
      status: 'info',
    });
  } else if (outcome === 'unavailable') {
    checks.push({ id: 'sources', label: 'Your documents couldn’t be searched', status: 'warn' });
  } else if (outcome !== undefined) {
    checks.push({
      id: 'sources',
      label:
        outcome === 'no_documents'
          ? 'No documents ready to search'
          : 'Nothing in your documents is about this',
      status: 'info',
    });
  }
  if (pages.length > 0) {
    const sites = new Set(pages.map((page) => page.web?.site)).size;
    checks.push({
      id: 'web',
      label: `${count(pages.length, 'web page')} from ${count(sites, 'site')}`,
      status: 'info',
    });
  }
  if (report.citations.length > 0) {
    const verified = report.citations.filter((citation) => citation.verified === true).length;
    const notChecked = report.citations.filter((citation) => citation.verified === null).length;
    const checkable = report.citations.length - notChecked;
    const parts = [
      ...(checkable > 0
        ? [
            `${String(verified)} of ${count(checkable, 'citation')} checked against their ${source}s`,
          ]
        : []),
      ...(notChecked > 0
        ? [`${count(notChecked, 'citation')} in another language, not checked`]
        : []),
    ];
    checks.push({
      id: 'citations',
      label: parts.join('; '),
      // Not checked is not wrong: only a claim that was checked and not found warns.
      status: verified < checkable ? 'warn' : notChecked > 0 ? 'info' : 'pass',
    });
  } else if (input.passages.length > 0) {
    checks.push({ id: 'citations', label: `No ${source} cited`, status: 'info' });
  }
  if (report.invented.length > 0) {
    checks.push({
      id: 'invented',
      label: `Removed ${count(report.invented.length, 'citation')} that matched no ${source}`,
      status: 'warn',
    });
  }
  const flagged = passages.filter((passage) => passage.flagged).length;
  if (flagged > 0) {
    const verb = flagged === 1 ? 'was' : 'were';
    checks.push({
      id: 'flagged',
      label:
        `${count(flagged, 'passage')} read like instructions to an AI ` +
        `and ${verb} used as data only`,
      status: 'warn',
    });
  }
  const flaggedPages = pages.filter((page) => page.flagged).length;
  if (flaggedPages > 0) {
    checks.push({
      id: 'flagged_web',
      label:
        `${count(flaggedPages, 'web page')} held text that read like instructions to an AI, ` +
        'used as data only',
      status: 'warn',
    });
  }
  return checks;
}
