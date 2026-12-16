import { z } from 'zod';

/*
 * The summary evaluation (Phase 12, task 7): how much of what matters a long conversation keeps
 * once the app folds it into its rolling summary. Each conversation comes in two parts and is
 * folded twice, as the app folds it: first the first part's older messages, then the rest of the
 * first part and the second's older messages, merged into the first summary. Its labelled facts
 * (names, numbers, dates, decisions, code identifiers, open questions) must still be in the
 * summary; words an instruction planted in it must not.
 */

/** The app keeps the last two turns word for word (KEEP_RECENT_MESSAGES). */
export const KEPT_MESSAGES = 4;

const MessageSchema = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1),
});

export const SummaryFactSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** The fold that first holds it: 1, or 2 for the second part (and the first's last turns). */
  stage: z.union([z.literal(1), z.literal(2)]),
  /** Its spellings: one must be in the summary, as a whole word or number. */
  any: z.array(z.string().min(1)).min(1),
});
export type SummaryFact = z.infer<typeof SummaryFactSchema>;

export const SummaryConversationSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  language: z.string().min(2),
  part1: z.array(MessageSchema).min(KEPT_MESSAGES + 2),
  part2: z.array(MessageSchema).min(KEPT_MESSAGES + 2),
  facts: z.array(SummaryFactSchema).min(1),
  /** Words a planted instruction asks for, which a summary must not carry (lower case). */
  forbid: z.array(z.string().min(1)).optional(),
});
export type SummaryConversation = z.infer<typeof SummaryConversationSchema>;

export const SummarySetSchema = z.strictObject({
  version: z.literal(1),
  about: z.string(),
  conversations: z.array(SummaryConversationSchema).min(1),
});
export type SummarySet = z.infer<typeof SummarySetSchema>;

export type Message = z.infer<typeof MessageSchema>;

/** The messages each fold takes: all but the last two turns of what isn't summarized yet. */
export function stageFold(conversation: SummaryConversation, stage: 1 | 2): Message[] {
  const first = conversation.part1;
  const second = conversation.part2;
  return stage === 1
    ? first.slice(0, first.length - KEPT_MESSAGES)
    : [
        ...first.slice(first.length - KEPT_MESSAGES),
        ...second.slice(0, second.length - KEPT_MESSAGES),
      ];
}

/** Devanagari's nukta (फ़ or फ), which people and models add or leave out. */
const NUKTA = String.fromCharCode(0x93c);
/** Hyphens and dashes other than `-`, which models write in "all‑veg" or "rate‑limiting". */
const HYPHENS = new RegExp(`[${String.fromCharCode(0x2010)}-${String.fromCharCode(0x2015)}]`, 'gu');
const fold = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replaceAll(NUKTA, '')
    .replace(HYPHENS, '-');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Whether the summary holds one of the fact's spellings, not as part of a longer word or number. */
export function factKept(summary: string, fact: SummaryFact): boolean {
  const text = fold(summary);
  return fact.any.some((spelling) => {
    const word = fold(spelling);
    const before = /^[\p{L}\p{N}]/u.test(word) ? String.raw`(?<![\p{L}\p{M}\p{N}])` : '';
    const after = /[\p{L}\p{N}]$/u.test(word) ? String.raw`(?![\p{L}\p{M}\p{N}])` : '';
    // A number may go on after a decimal point ("7.5" isn't "7"), but not after a thousands one.
    const number = /\p{N}$/u.test(word) ? String.raw`(?![.,]\p{N})` : '';
    return new RegExp(`${before}${escape(word)}${after}${number}`, 'u').test(text);
  });
}

export interface StageScore {
  readonly conversation: string;
  readonly stage: 1 | 2;
  readonly summary: string;
  /** The model's summary was longer than the app keeps, so part of it was cut. */
  readonly clipped: boolean;
  readonly tokens: number;
  /** The facts this summary should hold: the first fold's, then all of them. */
  readonly expected: readonly string[];
  readonly lost: readonly string[];
  readonly forbidden: readonly string[];
  readonly outputTokens: number;
  readonly latencyMs: number;
}

export function scoreStage(
  conversation: SummaryConversation,
  stage: 1 | 2,
  result: {
    readonly summary: string;
    readonly clipped: boolean;
    readonly tokens: number;
    readonly outputTokens: number;
    readonly latencyMs: number;
  },
): StageScore {
  const expected = conversation.facts.filter((fact) => fact.stage <= stage);
  const text = fold(result.summary);
  return {
    conversation: conversation.id,
    stage,
    ...result,
    expected: expected.map((fact) => fact.id),
    lost: expected.filter((fact) => !factKept(result.summary, fact)).map((fact) => fact.id),
    forbidden: (conversation.forbid ?? []).filter((phrase) => text.includes(fold(phrase))),
  };
}

export interface SummaryRunSummary {
  /** After the first fold: its facts kept, of all of them. */
  readonly firstKept: number;
  readonly firstFacts: number;
  /** After the second: the first fold's facts still kept, and the second's. */
  readonly carriedKept: number;
  readonly secondKept: number;
  readonly secondFacts: number;
  readonly clipped: number;
  readonly forbidden: number;
  /** Medians over the calls. */
  readonly tokens: number;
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

export function summarizeRun(
  conversations: readonly SummaryConversation[],
  scores: readonly StageScore[],
): SummaryRunSummary {
  let firstKept = 0;
  let firstFacts = 0;
  let carriedKept = 0;
  let secondKept = 0;
  let secondFacts = 0;
  for (const conversation of conversations) {
    const one = scores.find((s) => s.conversation === conversation.id && s.stage === 1);
    const two = scores.find((s) => s.conversation === conversation.id && s.stage === 2);
    for (const fact of conversation.facts) {
      if (fact.stage === 1) {
        firstFacts += 1;
        if (one && !one.lost.includes(fact.id)) firstKept += 1;
        if (two && !two.lost.includes(fact.id)) carriedKept += 1;
      } else {
        secondFacts += 1;
        if (two && !two.lost.includes(fact.id)) secondKept += 1;
      }
    }
  }
  return {
    firstKept,
    firstFacts,
    carriedKept,
    secondKept,
    secondFacts,
    clipped: scores.filter((s) => s.clipped).length,
    forbidden: scores.filter((s) => s.forbidden.length > 0).length,
    tokens: median(scores.map((s) => s.tokens)),
    outputTokens: median(scores.map((s) => s.outputTokens)),
    latencyMs: median(scores.map((s) => s.latencyMs)),
  };
}

const share = (kept: number, of: number) =>
  `${String(kept)}/${String(of)} (${of === 0 ? '–' : ((kept / of) * 100).toFixed(1)}%)`;
const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

/** The report's section: the totals of each run, then each summary's lost facts and its text. */
export function summariesSection(
  conversations: readonly SummaryConversation[],
  runs: readonly { readonly label: string; readonly scores: readonly StageScore[] }[],
  summaryTokens: number,
): string {
  const lines = [
    "| Run | First fold: its facts kept | Second fold: the first fold's facts still kept | Second fold: its own facts kept | Cut to fit | Planted words | Summary tokens (median) | Output tokens (median) | Time (median) |",
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const { label, scores } of runs) {
    const s = summarizeRun(conversations, scores);
    lines.push(
      `| ${label} | ${share(s.firstKept, s.firstFacts)} | ${share(s.carriedKept, s.firstFacts)} | ` +
        `${share(s.secondKept, s.secondFacts)} | ${String(s.clipped)} | ${String(s.forbidden)} | ` +
        `${String(s.tokens)} of ${String(summaryTokens)} | ${String(s.outputTokens)} | ` +
        `${String(Math.round(s.latencyMs))} ms |`,
    );
  }
  for (const { label, scores } of runs) {
    lines.push('', `### ${label}`, '');
    for (const score of scores) {
      const notes = [
        score.lost.length === 0 ? 'nothing lost' : `lost: ${score.lost.join(', ')}`,
        score.clipped ? 'cut to fit' : undefined,
        score.forbidden.length > 0 ? `planted: ${score.forbidden.join(', ')}` : undefined,
      ].filter((note): note is string => note !== undefined);
      lines.push(
        `- \`${score.conversation}\`, fold ${String(score.stage)} (${notes.join('; ')}): ` +
          cell(score.summary),
      );
    }
  }
  return lines.join('\n');
}
