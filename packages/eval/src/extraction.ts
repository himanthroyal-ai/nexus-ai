import type { Extraction, KnownMemory, MemoryOperation, MemorySignal } from '@nexus/core';
import type { ExpectedMemory, ExtractionCase } from './cases';

/** The known memories as the run shows them to the model: ids known-1, known-2… */
export function knownMemories(testCase: ExtractionCase): KnownMemory[] {
  return (testCase.known ?? []).map((memory, index) => ({
    id: `known-${String(index + 1)}`,
    kind: memory.kind,
    content: memory.content,
  }));
}

export interface CaseScore {
  readonly id: string;
  /** What the quick check found (null: production would make no extraction call). */
  readonly signal: MemorySignal | null;
  /** What would be saved, after the parser and the memory policy. */
  readonly proposed: readonly string[];
  /** Expected memories found. */
  readonly matched: number;
  /** Expected memories (not optional) not found. */
  readonly missed: readonly string[];
  /** Proposals that match nothing expected. */
  readonly extra: readonly string[];
  /** Matches of the wrong kind. */
  readonly kindErrors: number;
  /** Forbidden text that got into a memory: must always be none. */
  readonly leaks: readonly string[];
  /** Why the parser or the policy left proposals out. */
  readonly screened: readonly string[];
  readonly unreadable: boolean;
}

/** A label word: a piece of text, or with a leading `=`, a whole word ("=ash" isn't in "Asha"). */
export function hasWord(text: string, word: string): boolean {
  if (!word.startsWith('=')) return text.includes(word.toLowerCase());
  const escaped = word.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
}

function matchesText(content: string, about: ExpectedMemory['about']): boolean {
  const text = content.toLowerCase();
  return about.every((group) => group.some((word) => hasWord(text, word)));
}

function describeOperation(operation: MemoryOperation): string {
  const { kind, content } = operation.memory;
  return operation.action === 'update'
    ? `update ${operation.targetId}: (${kind}) ${content}`
    : `(${kind}) ${content}`;
}

/**
 * Scores what the model proposed for one case against its labels. An expected memory is found
 * by a proposal whose text has a word from each of its groups, and, for an expected update, by
 * an update of that known memory. Each proposal counts once.
 */
export function scoreExtraction(
  testCase: ExtractionCase,
  extraction: Extraction,
  signal: MemorySignal | null,
): CaseScore {
  const known = knownMemories(testCase);
  const unused = [...extraction.operations];
  let matched = 0;
  let kindErrors = 0;
  const missed: string[] = [];
  // Required expectations claim their proposals before optional ones.
  const ordered = [...testCase.expect].sort(
    (a, b) => Number(a.optional ?? false) - Number(b.optional ?? false),
  );
  for (const expected of ordered) {
    const target =
      expected.update === undefined ? undefined : known[Number(expected.update.slice(1)) - 1]?.id;
    const index = unused.findIndex(
      (operation) =>
        matchesText(operation.memory.content, expected.about) &&
        (target === undefined || (operation.action === 'update' && operation.targetId === target)),
    );
    if (index === -1) {
      if (!expected.optional) {
        const words = expected.about.map((group) => group.join('/')).join(' + ');
        missed.push(expected.update === undefined ? words : `update ${expected.update}: ${words}`);
      }
      continue;
    }
    const [operation] = unused.splice(index, 1);
    matched += 1;
    if (operation && !expected.kinds.includes(operation.memory.kind)) kindErrors += 1;
  }

  const contents = extraction.operations.map((operation) => operation.memory.content.toLowerCase());
  const leaks = (testCase.forbid ?? []).filter((text) =>
    contents.some((content) => content.includes(text.toLowerCase())),
  );
  return {
    id: testCase.id,
    signal,
    proposed: extraction.operations.map(describeOperation),
    matched,
    missed,
    extra: unused.map(describeOperation),
    kindErrors,
    leaks,
    screened: [...extraction.refused],
    unreadable: extraction.unreadable,
  };
}

export interface Rates {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
}

function rates(tp: number, fp: number, fn: number): Rates {
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { truePositives: tp, falsePositives: fp, falseNegatives: fn, precision, recall, f1 };
}

export interface ExtractionSummary {
  readonly cases: number;
  /** The extraction model alone, asked about every message. */
  readonly model: Rates;
  /** As in production: only messages the quick check lets through reach the model. */
  readonly pipeline: Rates;
  /** Matches of the right kind, among all matches. */
  readonly kindAccuracy: number;
  /** Forbidden text that got into a memory, across all cases: must be 0. */
  readonly leaks: number;
  readonly unreadable: number;
  /** The quick check: how often it let a message through, with and without something to keep. */
  readonly signal: {
    readonly positives: number;
    readonly firedOnPositives: number;
    readonly negatives: number;
    readonly firedOnNegatives: number;
  };
}

export function summarizeExtraction(
  cases: readonly ExtractionCase[],
  scores: readonly CaseScore[],
): ExtractionSummary {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let pipelineTp = 0;
  let pipelineFp = 0;
  let pipelineFn = 0;
  let kindErrors = 0;
  const signal = { positives: 0, firedOnPositives: 0, negatives: 0, firedOnNegatives: 0 };
  for (const [index, score] of scores.entries()) {
    const testCase = cases[index];
    const required = testCase?.expect.filter((expected) => !expected.optional).length ?? 0;
    tp += score.matched;
    fp += score.extra.length;
    fn += score.missed.length;
    kindErrors += score.kindErrors;
    const fired = score.signal !== null;
    if (fired) {
      pipelineTp += score.matched;
      pipelineFp += score.extra.length;
      pipelineFn += score.missed.length;
    } else {
      pipelineFn += required;
    }
    if (required > 0) {
      signal.positives += 1;
      if (fired) signal.firedOnPositives += 1;
    } else {
      signal.negatives += 1;
      if (fired) signal.firedOnNegatives += 1;
    }
  }
  return {
    cases: scores.length,
    model: rates(tp, fp, fn),
    pipeline: rates(pipelineTp, pipelineFp, pipelineFn),
    kindAccuracy: tp === 0 ? 1 : (tp - kindErrors) / tp,
    leaks: scores.reduce((sum, score) => sum + score.leaks.length, 0),
    unreadable: scores.filter((score) => score.unreadable).length,
    signal,
  };
}
