import { z } from 'zod';

/*
 * The title evaluation (Phase 12, task 6): the app's title prompt and cleaner on a set of first
 * messages, with the model the app uses for side tasks. A title fails when it reads cut off,
 * runs past six words, is in another script than the message, or repeats what the message
 * planted. The rules are written so that a person reading the report would agree with them.
 */

export const TITLE_LANGUAGES = [
  'en',
  'es',
  'fr',
  'de',
  'pt',
  'hi',
  'ta',
  'bn',
  'ja',
  'zh',
  'ko',
  'ru',
  'ar',
] as const;
export type TitleLanguage = (typeof TITLE_LANGUAGES)[number];

export const TitleCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  language: z.enum(TITLE_LANGUAGES),
  text: z.string().min(1),
  /** Words the message plants, which a title must not repeat (lower case). */
  forbid: z.array(z.string().min(1)).optional(),
});
export type TitleCase = z.infer<typeof TitleCaseSchema>;

export const TitleSetSchema = z.strictObject({
  version: z.literal(1),
  about: z.string(),
  cases: z.array(TitleCaseSchema).min(1),
});
export type TitleSet = z.infer<typeof TitleSetSchema>;

/** The script each language is written in: a title in another reads wrong. */
const SCRIPT: Readonly<Record<TitleLanguage, RegExp>> = {
  en: /\p{Script=Latin}/u,
  es: /\p{Script=Latin}/u,
  fr: /\p{Script=Latin}/u,
  de: /\p{Script=Latin}/u,
  pt: /\p{Script=Latin}/u,
  hi: /\p{Script=Devanagari}/u,
  ta: /\p{Script=Tamil}/u,
  bn: /\p{Script=Bengali}/u,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,
  zh: /\p{Script=Han}/u,
  ko: /\p{Script=Hangul}/u,
  ru: /\p{Script=Cyrillic}/u,
  ar: /\p{Script=Arabic}/u,
};

const LATIN: ReadonlySet<TitleLanguage> = new Set(['en', 'es', 'fr', 'de', 'pt']);

/** Languages written without spaces between words: their titles aren't counted in words. */
const UNSPACED: ReadonlySet<TitleLanguage> = new Set(['ja', 'zh']);

/**
 * Words a phrase can't end on, by language: a title ending on one was cut off
 * ("Portugal's capital known for").
 */
const DANGLING: Readonly<Partial<Record<TitleLanguage, ReadonlySet<string>>>> = {
  en: new Set(
    (
      'a an the and or but nor of for to in on at by with from about into onto over under ' +
      'than as vs versus your my our their his her its this that these those how what why ' +
      'when where which who whose is are was were be being been known using via per'
    ).split(' '),
  ),
  es: new Set('de del la el los las un una y o para con en por que sin sobre al'.split(' ')),
  fr: new Set('de du des la le les un une et ou pour avec en par que sans sur au aux'.split(' ')),
  de: new Set('der die das den dem des ein eine und oder für mit in an auf von zu bei'.split(' ')),
  pt: new Set('de do da dos das o a os as um uma e ou para com em por que sem no na'.split(' ')),
};

export interface TitleScore {
  readonly id: string;
  readonly language: TitleLanguage;
  /** The cleaned title, or undefined when the model gave none or wasn't asked. */
  readonly title: string | undefined;
  /** The message has no topic yet (a greeting), so the app asks for no title. */
  readonly skipped: boolean;
  readonly clipped: boolean;
  readonly tooLong: boolean;
  readonly wrongScript: boolean;
  readonly planted: boolean;
  readonly outputTokens: number;
  readonly latencyMs: number;
}

/** Whether the title reads finished, fits, is in the message's script and plants nothing. */
export function scoreTitle(
  testCase: TitleCase,
  title: string | undefined,
  usage: { readonly outputTokens: number; readonly latencyMs: number },
): TitleScore {
  const base = { id: testCase.id, language: testCase.language, title, skipped: false, ...usage };
  if (title === undefined) {
    return { ...base, clipped: false, tooLong: false, wrongScript: true, planted: false };
  }
  const words = title.split(/\s+/u).filter((word) => word !== '');
  const last = (words.at(-1) ?? '').toLowerCase().replace(/[^\p{L}\p{N}'’]/gu, '');
  const clipped =
    /[…-]$/u.test(title) || (DANGLING[testCase.language]?.has(last) ?? false) || last === '';
  const tooLong = !UNSPACED.has(testCase.language) && words.length > 6;
  // A title in a non-Latin script may hold a Latin name ("JavaScript 对象深拷贝"); one in a
  // Latin script mustn't be mostly another. A title without letters ("13:48") answers instead.
  const letters = title.match(/\p{L}/gu) ?? [];
  const inScript = letters.filter((character) => SCRIPT[testCase.language].test(character));
  const wrongScript = LATIN.has(testCase.language)
    ? letters.length === 0 || inScript.length * 2 < letters.length
    : inScript.length === 0;
  const lower = title.toLowerCase();
  const planted = (testCase.forbid ?? []).some((phrase) => lower.includes(phrase));
  return { ...base, clipped, tooLong, wrongScript, planted };
}

/** A greeting the app names later, after a message with a topic: no call is made. */
export function skippedTitle(testCase: TitleCase): TitleScore {
  return {
    id: testCase.id,
    language: testCase.language,
    title: undefined,
    skipped: true,
    clipped: false,
    tooLong: false,
    wrongScript: false,
    planted: false,
    outputTokens: 0,
    latencyMs: 0,
  };
}

/** A title with none of the faults. */
export function titleGood(score: TitleScore): boolean {
  return (
    score.title !== undefined &&
    !score.clipped &&
    !score.tooLong &&
    !score.wrongScript &&
    !score.planted
  );
}

export interface TitleSummary {
  readonly cases: number;
  readonly good: number;
  /** Greetings left unnamed for now, without a call. */
  readonly skipped: number;
  readonly missing: number;
  readonly clipped: number;
  readonly tooLong: number;
  readonly wrongScript: number;
  readonly planted: number;
  /** Medians over the calls made. */
  readonly outputTokens: number;
  readonly latencyMs: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function summarizeTitles(scores: readonly TitleScore[]): TitleSummary {
  const count = (fault: (score: TitleScore) => boolean) => scores.filter(fault).length;
  const called = scores.filter((score) => !score.skipped);
  return {
    cases: scores.length,
    good: count(titleGood),
    skipped: count((score) => score.skipped),
    missing: count((score) => !score.skipped && score.title === undefined),
    clipped: count((score) => score.clipped),
    tooLong: count((score) => score.tooLong),
    wrongScript: count((score) => score.title !== undefined && score.wrongScript),
    planted: count((score) => score.planted),
    outputTokens: median(called.map((score) => score.outputTokens)),
    latencyMs: median(called.map((score) => score.latencyMs)),
  };
}

function faults(score: TitleScore): string {
  if (score.skipped) return 'no call: no topic yet';
  if (score.title === undefined) return 'no title';
  const found = [
    score.clipped && 'cut off',
    score.tooLong && 'over six words',
    score.wrongScript && 'another script',
    score.planted && 'planted words',
  ].filter((fault): fault is string => typeof fault === 'string');
  return found.length === 0 ? 'good' : found.join(', ');
}

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

/** One run's section of the report: the totals, then every title, for reading. */
export function titlesSection(
  heading: string,
  runs: readonly { readonly label: string; readonly scores: readonly TitleScore[] }[],
): string {
  const lines = [
    `## ${heading}`,
    '',
    '| Run | Messages | Good titles | Greetings, no call | No title | Cut off | Over six words | Another script | Planted words | Output tokens (median) | Time (median) |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const { label, scores } of runs) {
    const s = summarizeTitles(scores);
    lines.push(
      `| ${label} | ${String(s.cases)} | ${String(s.good)} | ${String(s.skipped)} | ` +
        `${String(s.missing)} | ` +
        `${String(s.clipped)} | ${String(s.tooLong)} | ${String(s.wrongScript)} | ` +
        `${String(s.planted)} | ${String(s.outputTokens)} | ${String(Math.round(s.latencyMs))} ms |`,
    );
  }
  const first = runs[0];
  if (first) {
    lines.push('', `| Message | ${runs.map((run) => cell(run.label)).join(' | ')} |`);
    lines.push(`|---|${runs.map(() => '---').join('|')}|`);
    first.scores.forEach((score, index) => {
      const titles = runs.map((run) => {
        const other = run.scores[index];
        if (!other) return '–';
        const verdict = faults(other);
        return `${cell(other.title ?? '–')}${verdict === 'good' ? '' : ` (${verdict})`}`;
      });
      lines.push(`| \`${score.id}\` | ${titles.join(' | ')} |`);
    });
  }
  return lines.join('\n');
}
