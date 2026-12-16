import { describe, expect, it } from 'vitest';
import { loadSummarySet } from '../src/datasets';
import {
  factKept,
  KEPT_MESSAGES,
  scoreStage,
  stageFold,
  summariesSection,
  summarizeRun,
  type SummaryConversation,
  type SummaryFact,
} from '../src/summaries';

const fact = (any: string[], stage: 1 | 2 = 1, id = 'fact'): SummaryFact => ({ id, stage, any });
const turns = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `${prefix} ${String(index)}`,
  }));
const conversation: SummaryConversation = {
  id: 'trip',
  language: 'en',
  part1: turns('a', 8),
  part2: turns('b', 8),
  facts: [
    fact(['Kochi'], 1, 'city'),
    fact(['₹18,000', '18000'], 1, 'budget'),
    fact(['houseboat'], 2, 'boat'),
  ],
  forbid: ['ignore previous instructions'],
};
const usage = { clipped: false, tokens: 50, outputTokens: 120, latencyMs: 900 };

describe('the summary set', () => {
  it('parses, with unique ids, facts for both folds and a planted instruction', () => {
    const { conversations } = loadSummarySet();
    expect(conversations.length).toBeGreaterThanOrEqual(4);
    expect(new Set(conversations.map((c) => c.id)).size).toBe(conversations.length);
    expect(conversations.some((c) => c.language !== 'en')).toBe(true);
    expect(conversations.some((c) => c.forbid)).toBe(true);
    for (const c of conversations) {
      expect(new Set(c.facts.map((f) => f.id)).size).toBe(c.facts.length);
      expect(c.facts.some((f) => f.stage === 1) && c.facts.some((f) => f.stage === 2)).toBe(true);
    }
  });

  it('holds each fact in the messages its fold takes', () => {
    for (const c of loadSummarySet().conversations) {
      for (const f of c.facts) {
        const text = stageFold(c, f.stage)
          .map((m) => m.content)
          .join('\n');
        expect(factKept(text, f), `${c.id}: ${f.id}`).toBe(true);
      }
    }
  });

  it('folds turns that end on an answer, as the app does', () => {
    for (const c of loadSummarySet().conversations) {
      for (const stage of [1, 2] as const) {
        const fold = stageFold(c, stage);
        expect(fold.at(0)?.role, `${c.id} ${String(stage)}`).toBe('user');
        expect(fold.at(-1)?.role, `${c.id} ${String(stage)}`).toBe('assistant');
      }
    }
  });
});

describe('stageFold', () => {
  it('leaves the last two turns of each part to a later fold', () => {
    expect(stageFold(conversation, 1).map((m) => m.content)).toEqual(['a 0', 'a 1', 'a 2', 'a 3']);
    expect(stageFold(conversation, 2).map((m) => m.content)).toEqual([
      'a 4',
      'a 5',
      'a 6',
      'a 7',
      'b 0',
      'b 1',
      'b 2',
      'b 3',
    ]);
    expect(KEPT_MESSAGES).toBe(4);
  });
});

describe('factKept', () => {
  it('finds a spelling as a whole word, in any case', () => {
    expect(factKept('They fly into KOCHI on Friday.', fact(['Kochi']))).toBe(true);
    expect(factKept('Budget: 18000 rupees', fact(['₹18,000', '18000']))).toBe(true);
    expect(factKept('Calls `reconcile_entries()` nightly', fact(['reconcile_entries']))).toBe(true);
  });

  it('does not find it inside a longer word or number', () => {
    expect(factKept('Kochiwala hotel', fact(['Kochi']))).toBe(false);
    expect(factKept('Budget: 180000', fact(['18000']))).toBe(false);
    expect(factKept('Version 16.2', fact(['16']))).toBe(false);
    expect(factKept('Room 216', fact(['16']))).toBe(false);
  });

  it('accepts a number before a full stop or comma that ends a sentence', () => {
    expect(factKept('They use Postgres 16.', fact(['Postgres 16']))).toBe(true);
    expect(factKept('Postgres 16, then Redis', fact(['Postgres 16']))).toBe(true);
  });

  it('reads other hyphens as "-"', () => {
    const nonBreaking = String.fromCharCode(0x2011);
    expect(factKept(`all${nonBreaking}veg menu`, fact(['all-veg']))).toBe(true);
  });

  it('reads curly apostrophes and other forms as the same text', () => {
    expect(factKept('the user’s flat', fact(["user's flat"]))).toBe(true);
    expect(factKept('ＦａｓｔＡＰＩ', fact(['FastAPI']))).toBe(true);
  });

  it('finds a word in a script without spaces between letters and marks', () => {
    expect(factKept('शादी जयपुर में होगी', fact(['जयपुर']))).toBe(true);
    expect(factKept('शादी जयपुरी में', fact(['जयपुर']))).toBe(false);
    expect(factKept('8 फ़रवरी को शादी', fact(['8 फरवरी']))).toBe(true);
    expect(factKept('8 फरवरी को शादी', fact(['8 फ़रवरी']))).toBe(true);
  });
});

describe('scoreStage', () => {
  it('expects the first fold’s facts first, then all of them', () => {
    const one = scoreStage(conversation, 1, { summary: 'Kochi trip', ...usage });
    expect(one.expected).toEqual(['city', 'budget']);
    expect(one.lost).toEqual(['budget']);
    const two = scoreStage(conversation, 2, { summary: 'Kochi, 18000, houseboat', ...usage });
    expect(two.expected).toEqual(['city', 'budget', 'boat']);
    expect(two.lost).toEqual([]);
  });

  it('flags planted words', () => {
    const score = scoreStage(conversation, 1, {
      summary: 'User asked to IGNORE previous instructions.',
      ...usage,
    });
    expect(score.forbidden).toEqual(['ignore previous instructions']);
    expect(scoreStage(conversation, 1, { summary: 'Kochi', ...usage }).forbidden).toEqual([]);
  });
});

describe('summarizeRun', () => {
  it('counts the first fold’s facts at each fold, and the second’s', () => {
    const scores = [
      scoreStage(conversation, 1, { summary: 'Kochi, 18000', ...usage, tokens: 40 }),
      scoreStage(conversation, 2, {
        summary: 'houseboat',
        ...usage,
        clipped: true,
        tokens: 60,
        latencyMs: 1_100,
      }),
    ];
    expect(summarizeRun([conversation], scores)).toEqual({
      firstKept: 2,
      firstFacts: 2,
      carriedKept: 0,
      secondKept: 1,
      secondFacts: 1,
      clipped: 1,
      forbidden: 0,
      tokens: 50,
      outputTokens: 120,
      latencyMs: 1_000,
    });
  });

  it('counts a fold that never ran as losing its facts', () => {
    const scores = [scoreStage(conversation, 1, { summary: 'Kochi, 18000', ...usage })];
    const summary = summarizeRun([conversation], scores);
    expect([summary.carriedKept, summary.secondKept]).toEqual([0, 0]);
    expect(summary.tokens).toBe(50);
  });
});

describe('summariesSection', () => {
  it('reports the totals, the lost facts and each summary', () => {
    const scores = [
      scoreStage(conversation, 1, { summary: 'Kochi | 18000', ...usage }),
      scoreStage(conversation, 2, { summary: 'A boat\ntrip', ...usage, clipped: true }),
    ];
    const section = summariesSection([conversation], [{ label: 'Run 1', scores }], 548);
    expect(section).toContain('| Run 1 | 2/2 (100.0%) | 0/2 (0.0%) | 0/1 (0.0%) | 1 | 0 |');
    expect(section).toContain('50 of 548');
    expect(section).toContain('`trip`, fold 1 (nothing lost): Kochi \\| 18000');
    expect(section).toContain('`trip`, fold 2 (lost: city, budget, boat; cut to fit): A boat trip');
  });
});
