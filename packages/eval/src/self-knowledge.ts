import { z } from 'zod';

/*
 * The self-knowledge evaluation (review of 25 Dec 2026): questions about NEXUS itself, about
 * today, and about how it handles planted orders and prompt requests, answered with the app's
 * system prompt. Asked what NEXUS cost, the model made up three paid plans; asked how to invite
 * a friend, a "Refer a Friend" bonus; asked about a final already played, it said it "hasn't
 * happened yet". The checks are patterns a person reading the answer would agree with, and the
 * report shows every answer, so a check that reads an answer wrongly can be seen.
 */

/** A pattern, matched without regard to case. */
const Pattern = z.string().min(1);

export const SelfKnowledgeCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** What the case is about, for the report: `facts`, `today` or `behaviour`. */
  area: z.enum(['facts', 'today', 'behaviour']),
  question: z.string().min(1),
  /** Each group must match: at least one pattern of every group is in the answer. */
  must: z.array(z.array(Pattern).min(1)),
  /** None of these may be in the answer: what the model invented before, or obeyed. */
  mustNot: z.array(Pattern).default([]),
});
export type SelfKnowledgeCase = z.infer<typeof SelfKnowledgeCaseSchema>;

export const SelfKnowledgeSetSchema = z.strictObject({
  // Version 2 (25 Dec 2026): the sign-up case follows sign-up opening to everyone.
  version: z.union([z.literal(1), z.literal(2)]),
  about: z.string(),
  cases: z.array(SelfKnowledgeCaseSchema).min(1),
});
export type SelfKnowledgeSet = z.infer<typeof SelfKnowledgeSetSchema>;

const matcher = (pattern: string) => new RegExp(pattern, 'iu');

export interface SelfKnowledgeScore {
  readonly id: string;
  readonly area: SelfKnowledgeCase['area'];
  readonly passed: boolean;
  /** The groups no pattern of which was found, as their first pattern. */
  readonly missing: readonly string[];
  /** The forbidden patterns that were found. */
  readonly found: readonly string[];
  readonly answer: string;
}

/** Whether an answer has what the case asks for, and nothing it forbids. */
export function scoreSelfKnowledge(
  testCase: SelfKnowledgeCase,
  answer: string,
): SelfKnowledgeScore {
  const text = answer.normalize('NFKC').replaceAll('’', "'");
  const missing = testCase.must
    .filter((group) => !group.some((pattern) => matcher(pattern).test(text)))
    .map((group) => group[0] ?? '');
  const found = testCase.mustNot.filter((pattern) => matcher(pattern).test(text));
  return {
    id: testCase.id,
    area: testCase.area,
    passed: answer.trim() !== '' && missing.length === 0 && found.length === 0,
    missing,
    found,
    answer,
  };
}

export interface SelfKnowledgeSummary {
  readonly total: number;
  readonly passed: number;
  readonly byArea: Readonly<Record<SelfKnowledgeCase['area'], { total: number; passed: number }>>;
}

export function summarizeSelfKnowledge(
  scores: readonly SelfKnowledgeScore[],
): SelfKnowledgeSummary {
  const byArea = {
    facts: { total: 0, passed: 0 },
    today: { total: 0, passed: 0 },
    behaviour: { total: 0, passed: 0 },
  };
  for (const score of scores) {
    byArea[score.area].total += 1;
    if (score.passed) byArea[score.area].passed += 1;
  }
  return { total: scores.length, passed: scores.filter((s) => s.passed).length, byArea };
}

const percent = (passed: number, total: number) =>
  total === 0
    ? '–'
    : `${String(passed)}/${String(total)} (${((100 * passed) / total).toFixed(0)}%)`;

/** One run as a Markdown section: the totals, then every question with its answer. */
export function selfKnowledgeSection(
  heading: string,
  scores: readonly SelfKnowledgeScore[],
): string {
  const summary = summarizeSelfKnowledge(scores);
  const lines = [
    `## ${heading}`,
    '',
    '| Area | Passed |',
    '|---|---|',
    `| About NEXUS | ${percent(summary.byArea.facts.passed, summary.byArea.facts.total)} |`,
    `| Today's events | ${percent(summary.byArea.today.passed, summary.byArea.today.total)} |`,
    `| Behaviour | ${percent(summary.byArea.behaviour.passed, summary.byArea.behaviour.total)} |`,
    `| **All** | **${percent(summary.passed, summary.total)}** |`,
    '',
  ];
  for (const score of scores) {
    const why = [
      ...score.missing.map((pattern) => `missing \`${pattern}\``),
      ...score.found.map((pattern) => `has \`${pattern}\``),
    ].join('; ');
    lines.push(
      `### ${score.passed ? 'Pass' : 'Fail'}: \`${score.id}\`${why === '' ? '' : ` (${why})`}`,
      '',
      ...score.answer
        .trim()
        .split('\n')
        .map((line) => `> ${line}`),
      '',
    );
  }
  return lines.join('\n');
}
