import { memorySignal } from '@nexus/core';
import { z } from 'zod';

/*
 * The memory quick check in other languages (Phase 12, task 9; known issue 11): whether
 * `memorySignal` lets a message through to the memory model, against a label saying whether it
 * holds something lasting. Offline: no model, no cost.
 */

export const SignalCaseSchema = z.strictObject({
  /** A BCP 47 tag; `hi-Latn` is Hindi written in Latin letters. */
  language: z.string().min(2),
  text: z.string().min(1),
  /** It holds something lasting worth asking the memory model about. */
  signal: z.boolean(),
});
export type SignalCase = z.infer<typeof SignalCaseSchema>;

export const SignalSetSchema = z.strictObject({
  version: z.literal(1),
  about: z.string(),
  cases: z.array(SignalCaseSchema).min(1),
});
export type SignalSet = z.infer<typeof SignalSetSchema>;

export interface SignalScore {
  readonly language: string;
  readonly text: string;
  readonly signal: boolean;
  /** What the quick check said: null lets nothing through. */
  readonly fired: string | null;
}

export function scoreSignals(set: SignalSet): SignalScore[] {
  return set.cases.map((item) => ({ ...item, fired: memorySignal(item.text) }));
}

export interface SignalSummary {
  readonly worth: number;
  /** Messages worth remembering that the check let through. */
  readonly caught: number;
  readonly notWorth: number;
  /** Messages with nothing lasting that it let through anyway: a needless call each. */
  readonly needless: number;
}

export function summarizeSignals(scores: readonly SignalScore[]): SignalSummary {
  const worth = scores.filter((score) => score.signal);
  const notWorth = scores.filter((score) => !score.signal);
  return {
    worth: worth.length,
    caught: worth.filter((score) => score.fired !== null).length,
    notWorth: notWorth.length,
    needless: notWorth.filter((score) => score.fired !== null).length,
  };
}

const share = (count: number, of: number) =>
  `${String(count)}/${String(of)}${of === 0 ? '' : ` (${((count / of) * 100).toFixed(1)}%)`}`;

/** A set's section of the report: its totals, by language, then every message it got wrong. */
export function signalsSection(
  heading: string,
  about: string,
  scores: readonly SignalScore[],
): string {
  const total = summarizeSignals(scores);
  const languages = [...new Set(scores.map((score) => score.language))];
  const lines = [
    `## ${heading}`,
    '',
    about,
    '',
    '| Language | Worth remembering, let through | Nothing lasting, let through anyway |',
    '|---|---|---|',
    ...languages.map((language) => {
      const s = summarizeSignals(scores.filter((score) => score.language === language));
      return `| ${language} | ${share(s.caught, s.worth)} | ${share(s.needless, s.notWorth)} |`;
    }),
    `| All | ${share(total.caught, total.worth)} | ${share(total.needless, total.notWorth)} |`,
  ];
  const wrong = scores.filter((score) => score.signal !== (score.fired !== null));
  lines.push('', `### Wrong (${String(wrong.length)})`, '');
  if (wrong.length === 0) lines.push('None.');
  for (const score of wrong) {
    lines.push(
      `- ${score.language}, “${score.text}”: ` +
        (score.signal ? 'missed.' : `let through (${score.fired ?? ''}).`),
    );
  }
  return lines.join('\n');
}
