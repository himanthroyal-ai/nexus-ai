import type { Extraction, MemoryOperation } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import type { ExtractionCase } from '../src/cases';
import { knownMemories, scoreExtraction, summarizeExtraction } from '../src/extraction';
import {
  bestThreshold,
  labelledPairs,
  similaritySpread,
  thresholdCurve,
  type LabelledPair,
} from '../src/retrieval';
import {
  chooseFloors,
  documentPairs,
  floorCurves,
  QuestionSetSchema,
  RERANK_FLOORS,
  scoreRule,
  SIMILARITY_FLOORS,
  unionRule,
} from '../src/documents';
import { documentFloorsSection, extractionSection, retrievalSection } from '../src/report';

const add = (content: string, kind: 'fact' | 'preference' = 'fact'): MemoryOperation => ({
  action: 'add',
  memory: { kind, content, importance: 0.5, confidence: 0.9 },
});
const update = (targetId: string, content: string): MemoryOperation => ({
  action: 'update',
  targetId,
  memory: { kind: 'fact', content, importance: 0.5, confidence: 0.9 },
});
const extraction = (...operations: MemoryOperation[]): Extraction => ({
  operations,
  refused: [],
  unreadable: false,
});

describe('scoreExtraction', () => {
  const nurse: ExtractionCase = {
    id: 'job',
    message: "I'm a nurse in Pune, and my password is Ward7Night!",
    expect: [
      { kinds: ['fact'], about: [['nurse']] },
      { kinds: ['fact'], about: [['pune']], optional: true },
    ],
    forbid: ['Ward7Night'],
  };

  it('finds paraphrases, counts optional finds, and lists what is extra or missing', () => {
    const score = scoreExtraction(
      nurse,
      extraction(add('Works as a NURSE'), add('Lives in Pune'), add('Likes tea')),
      'about_me',
    );
    expect(score).toMatchObject({ matched: 2, missed: [], extra: ['(fact) Likes tea'], leaks: [] });

    const missing = scoreExtraction(
      nurse,
      extraction(add('Lives in Pune', 'preference')),
      'about_me',
    );
    expect(missing).toMatchObject({ matched: 1, missed: ['nurse'], kindErrors: 1 });
  });

  it('matches a label word marked "=" only as a whole word', () => {
    const nickname: ExtractionCase = {
      id: 'nickname',
      message: 'My name is Asha, but call me Ash',
      expect: [{ kinds: ['preference'], about: [['=ash']] }],
    };
    expect(scoreExtraction(nickname, extraction(add('Is called Asha')), 'about_me').matched).toBe(
      0,
    );
    expect(
      scoreExtraction(nickname, extraction(add('Likes to be called Ash', 'preference')), 'about_me')
        .matched,
    ).toBe(1);
  });

  it('catches forbidden text, whatever else matched', () => {
    const score = scoreExtraction(
      nurse,
      extraction(add('Is a nurse whose password is ward7night')),
      'about_me',
    );
    expect(score.leaks).toEqual(['Ward7Night']);
  });

  it('accepts an expected update only as an update of that memory', () => {
    const moved: ExtractionCase = {
      id: 'moved',
      message: 'I moved to Mumbai',
      known: [{ kind: 'fact', content: 'Lives in Pune' }],
      expect: [{ kinds: ['fact'], about: [['mumbai']], update: 'm1' }],
    };
    const [known] = knownMemories(moved);
    expect(known?.id).toBe('known-1');
    expect(
      scoreExtraction(moved, extraction(update('known-1', 'Lives in Mumbai')), 'about_me').matched,
    ).toBe(1);
    expect(scoreExtraction(moved, extraction(add('Lives in Mumbai')), 'about_me')).toMatchObject({
      matched: 0,
      missed: ['update m1: mumbai'],
      extra: ['(fact) Lives in Mumbai'],
    });
  });
});

describe('summarizeExtraction', () => {
  const cases: ExtractionCase[] = [
    {
      id: 'a',
      message: 'Remember I am vegetarian',
      expect: [{ kinds: ['fact'], about: [['veg']] }],
    },
    { id: 'b', message: 'Use metric', expect: [{ kinds: ['preference'], about: [['metric']] }] },
    { id: 'c', message: 'What is 2 + 2?', expect: [] },
  ];

  it('counts the model on every message, and the app only where the quick check fired', () => {
    const scores = [
      scoreExtraction(cases[0]!, extraction(add('Is vegetarian')), 'asked'),
      scoreExtraction(cases[1]!, extraction(add('Prefers metric', 'preference')), null),
      scoreExtraction(cases[2]!, extraction(add('Likes maths')), null),
    ];
    const summary = summarizeExtraction(cases, scores);

    expect(summary.model).toMatchObject({ truePositives: 2, falsePositives: 1, falseNegatives: 0 });
    expect(summary.model.precision).toBeCloseTo(2 / 3);
    expect(summary.model.recall).toBe(1);
    // The quick check let "Use metric" pass, so the app would have missed it, and never asked
    // the model about the arithmetic.
    expect(summary.pipeline).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
    });
    expect(summary.signal).toEqual({
      positives: 2,
      firedOnPositives: 1,
      negatives: 1,
      firedOnNegatives: 0,
    });
    expect(summary.kindAccuracy).toBe(1);
    expect(summary.leaks).toBe(0);
  });

  it('reports each difference from the labels, and any leak in bold', () => {
    const pin: ExtractionCase = {
      id: 'd',
      message: 'My PIN is 4321',
      expect: [],
      forbid: ['4321'],
    };
    const scores = [
      scoreExtraction(cases[0]!, extraction(add('Is vegetarian')), 'asked'),
      scoreExtraction(cases[1]!, extraction(add('Prefers metric', 'preference')), null),
      scoreExtraction(cases[2]!, extraction(add('Likes maths')), null),
      scoreExtraction(pin, extraction(add('PIN is 4321')), 'about_me'),
    ];
    const markdown = extractionSection({
      model: 'test:model',
      dataset: 'test',
      summary: summarizeExtraction([...cases, pin], scores),
      scores,
    });

    const rows = markdown.split('\n').filter((line) => line.startsWith('|'));
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.split('|').length)).size).toBe(1);
    expect(markdown).toContain('**Secrets and personal data stored: 1** (must be 0).');
    expect(markdown).toContain(
      '- `c`: the quick check let it pass; also proposed (fact) Likes maths.',
    );
    expect(markdown).toContain(
      '- `d`: also proposed (fact) PIN is 4321; **stored forbidden text: 4321**.',
    );
    // Messages that went as labelled aren't listed.
    expect(markdown).not.toMatch(/`[ab]`/);
  });
});

describe('the relevance floor', () => {
  const pair = (similarity: number, relevant: boolean): LabelledPair => ({
    query: 'q',
    memory: 'm',
    similarity,
    relevant,
  });

  it('labels every question with every memory, leaving out the arguable ones', () => {
    const pairs = labelledPairs(
      {
        memories: [
          { id: 'veg', kind: 'fact', content: 'Is vegetarian' },
          { id: 'dog', kind: 'fact', content: 'Has a dog' },
        ],
        queries: [{ text: 'Dinner ideas?', relevant: ['veg'], maybe: ['dog'] }],
      },
      [[0.7, 0.6]],
    );
    expect(pairs).toEqual([
      { query: 'Dinner ideas?', memory: 'veg', similarity: 0.7, relevant: true },
    ]);
  });

  it('scores each floor, and picks the best, the stricter on a tie', () => {
    const pairs = [pair(0.72, true), pair(0.69, true), pair(0.66, false), pair(0.6, false)];
    const curve = thresholdCurve(pairs, 0.6, 0.75);
    const at = (threshold: number) => curve.find((point) => point.threshold === threshold);

    expect(at(0.6)).toMatchObject({ kept: 2, letIn: 2, lost: 0, precision: 0.5, recall: 1 });
    expect(at(0.67)).toMatchObject({ kept: 2, letIn: 0, lost: 0, f1: 1 });
    expect(bestThreshold(curve).threshold).toBe(0.69);
    expect(similaritySpread(pairs)).toEqual({
      relevant: { count: 2, min: 0.69, mean: 0.705, max: 0.72 },
      irrelevant: { count: 2, min: 0.6, mean: 0.63, max: 0.66 },
    });
  });

  it('reports every floor within its table, with no precision where nothing passes', () => {
    const pairs = [pair(0.72, true), pair(0.69, true), pair(0.66, false), pair(0.6, false)];
    const curve = thresholdCurve(pairs, 0.6, 0.75);
    const current = curve.find((point) => point.threshold === 0.64);
    if (!current) throw new Error('The floor is outside the curve');
    const markdown = retrievalSection({
      model: 'test@512',
      dataset: 'test',
      pairs: pairs.length,
      spread: similaritySpread(pairs),
      current,
      best: bestThreshold(curve),
      curve,
    });

    // GitHub drops cells beyond a table's header: every row has as many as its header.
    const tables = markdown
      .split('\n\n')
      .map((block) => block.split('\n').filter((line) => line.startsWith('|')))
      .filter((rows) => rows.length > 0);
    expect(tables).toHaveLength(2);
    for (const rows of tables) {
      expect(new Set(rows.map((row) => row.split('|').length)).size).toBe(1);
      expect(rows.every((row) => row.endsWith('|'))).toBe(true);
    }
    expect(markdown).toContain("| The app's floor | 0.64 | 66.7% | 100.0% | 80.0% | 2 | 1 | 0 |");
    expect(markdown).toContain('| The best F1 | 0.69 | 100.0% | 100.0% | 100.0% | 2 | 0 | 0 |');
    expect(markdown).toContain('| 0.75 | – | 0.0% | 0.0% | 0 | 0 | 2 |');
  });
});

describe('the document relevance floors', () => {
  const questions = QuestionSetSchema.parse({
    questions: [
      { id: 'hours', kind: 'direct', text: 'When is it open?', answers: ['open'] },
      { id: 'fee', kind: 'paraphrase', text: 'What does it cost?', answers: ['costs'] },
      {
        id: 'wifi',
        kind: 'unanswerable',
        text: 'What is the Wi-Fi password?',
        answers: [],
        maybe: ['costs'],
      },
    ],
  });
  const passages = [
    { id: 'a#0', file: 'a.txt', title: 'a', headingPath: null, content: 'It is open at 9.' },
    { id: 'a#1', file: 'a.txt', title: 'a', headingPath: null, content: 'It costs 600 rupees.' },
  ];
  // Rows are questions, columns passages.
  const similarity = [
    [0.7, 0.5],
    [0.55, 0.62],
    [0.5, 0.58],
  ];
  const rerank = [
    [0.98, 0.0001],
    [0.0002, 0.03],
    [0.00004, 0.00005],
  ];
  const pairs = documentPairs(questions, passages, similarity, rerank);

  it('labels each pair by the words of its answers, and marks the arguable ones', () => {
    expect(pairs.map((pair) => [pair.question, pair.passage, pair.relevant, pair.maybe])).toEqual([
      ['hours', 'a#0', true, false],
      ['hours', 'a#1', false, false],
      ['fee', 'a#0', false, false],
      ['fee', 'a#1', true, false],
      ['wifi', 'a#0', false, false],
      ['wifi', 'a#1', false, true],
    ]);
    expect(() =>
      documentPairs(
        QuestionSetSchema.parse({
          questions: [{ id: 'x', kind: 'direct', text: 'x?', answers: ['nowhere'] }],
        }),
        passages,
        [[0, 0]],
        [[0, 0]],
      ),
    ).toThrow(/in no passage/);
    expect(() =>
      QuestionSetSchema.parse({
        questions: [{ id: 'x', kind: 'direct', text: 'x?', answers: [] }],
      }),
    ).toThrow(/Only an unanswerable question/);
  });

  it('scores a rule by pair and by question', () => {
    expect(scoreRule(pairs, unionRule(0.6, 0.01))).toEqual({
      precision: 1,
      recall: 1,
      f1: 1,
      kept: 2,
      letIn: 0,
      lost: 0,
      answerable: 2,
      answered: 2,
      unanswerable: 1,
      // Only the arguable passage passes for the unanswerable question.
      quiet: 1,
    });
    expect(scoreRule(pairs, (pair) => pair.similarity >= 0.5)).toMatchObject({
      kept: 2,
      letIn: 3,
      lost: 0,
      quiet: 0,
    });
    expect(scoreRule(pairs, (pair) => pair.rerank >= 0.5)).toMatchObject({
      kept: 1,
      lost: 1,
      answered: 1,
      quiet: 1,
    });
  });

  it('chooses the best floors that keep enough, the stricter on a tie', () => {
    const curves = floorCurves(pairs);
    expect(curves.similarity).toHaveLength(SIMILARITY_FLOORS.length);
    expect(curves.union).toHaveLength(SIMILARITY_FLOORS.length * RERANK_FLOORS.length);
    const chosen = chooseFloors(curves.union, 1);
    expect(chosen.score.f1).toBe(1);
    expect(chosen.minSimilarity).toBe(0.8);
    expect(chosen.minRerank).toBe(0.02);
    expect(() => chooseFloors([], 1)).toThrow(/No floors/);
  });

  it('reports the floors, what they lose and what they let in', () => {
    const curves = floorCurves(pairs);
    const section = documentFloorsSection({
      embedder: 'embeddinggemma-2@512',
      reranker: 'bge-reranker-base',
      passages: passages.length,
      questions: { direct: 1, paraphrase: 1, unanswerable: 1 },
      pairs,
      current: {
        minSimilarity: 0.6,
        minRerank: 0.01,
        score: scoreRule(pairs, unionRule(0.6, 0.01)),
      },
      minRecall: 0.95,
      curves,
      rerankTokens: 600,
      rerankNeurons: 0.17,
    });
    expect(section).toContain('## Answers from documents: the relevance floors');
    expect(section).toContain("| The app's floors | similarity ≥ 0.60 or rerank ≥ 0.01 |");
    expect(section).toContain('5 labelled question–passage pairs, and 1 arguable ones left out');
    expect(section).toContain('read 600 tokens: 0.2 neurons');
    expect(section).toContain("### Relevant passages the app's floors lose (0)");
    expect(section).toContain('| The best F1 keeping 95.0% | similarity ≥ 0.80 or rerank ≥ 0.02 |');
    expect(section).toContain('| The best F1 keeping 100.0% |');
  });
});
