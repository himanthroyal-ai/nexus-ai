import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { loadSignalSet } from '../src/datasets';
import { fromEnvironment } from '../src/providers';
import { scoreSignals, signalsSection, summarizeSignals } from '../src/signals';

/**
 * The memory quick check in other languages (`pnpm --filter @nexus/eval eval:signals`): offline,
 * through the app's `memorySignal`. `SIGNALS_LABEL` names the run in the report's file.
 */

const SETS = [
  {
    name: 'memory-signals.v1',
    heading: 'Tuning set (`memory-signals.v1`)',
    about: 'The messages the patterns were written from.',
  },
  {
    name: 'memory-signals-held-out.v1',
    heading: 'Held-out set (`memory-signals-held-out.v1`)',
    about:
      'Written at the same time, before any pattern, and never used to write one: the fairer ' +
      'measure of messages the patterns have not seen.',
  },
  {
    name: 'memory-signals-trigger-words.v1',
    heading: 'Trigger words, tuning (`memory-signals-trigger-words.v1`)',
    about:
      "Ordinary messages that use the check's words (always, from now on, note, my, I am…), " +
      'written from a probe of the first patterns and used to tighten them.',
  },
  {
    name: 'memory-signals-trigger-words-held-out.v1',
    heading: 'Trigger words, held out (`memory-signals-trigger-words-held-out.v1`)',
    about:
      'Written before the patterns were tightened and never used to tighten them: ordinary ' +
      "messages with the check's words, and lasting facts phrased in new ways.",
  },
] as const;

it('measures the memory quick check in other languages', () => {
  const label = fromEnvironment('SIGNALS_LABEL') ?? 'current';
  const date = new Date().toISOString().slice(0, 10);
  const results = SETS.map((set) => ({ ...set, scores: scoreSignals(loadSignalSet(set.name)) }));
  const markdown = [
    `# The memory quick check in other languages (${label}), ${date}`,
    '',
    "Each message goes through the app's `memorySignal`, the check that decides whether a turn " +
      'asks the memory model about it. A message worth remembering that it misses is never ' +
      'remembered on its own; one it lets through for nothing costs one small model call.',
    '',
    ...results.map((result) => `${signalsSection(result.heading, result.about, result.scores)}\n`),
  ].join('\n');
  const reports = new URL('../reports/', import.meta.url);
  mkdirSync(reports, { recursive: true });
  writeFileSync(new URL(`memory-signals-${label}-${date}.md`, reports), markdown);
  writeFileSync(
    new URL(`memory-signals-${label}-${date}.json`, reports),
    `${JSON.stringify(
      results.map(({ name, scores }) => ({ name, summary: summarizeSignals(scores), scores })),
      null,
      2,
    )}\n`,
  );
  console.log(`\n${markdown}`);
  expect(results.every((result) => result.scores.length > 0)).toBe(true);
});
