import { DocumentChunkInputSchema, DocumentCreateSchema } from '@nexus/shared';
import { z } from 'zod';

/**
 * Answers from documents: the relevance floors, retrieval and answers (ARCHITECTURE §9). The
 * passages the app's parsers cut from the fixture corpus, and labelled questions about them. No
 * file access: the API's live tests import these inside workerd.
 */

export const CorpusDocumentSchema = z.strictObject({
  /** The file's name without its extension: `handbook`. */
  id: z.string().min(1),
  /** Its path under datasets/documents. */
  file: z.string().min(1),
  /** The body that starts it, as the browser sends it. */
  create: DocumentCreateSchema,
  /** Its passages, as the browser sends them. */
  passages: z.array(DocumentChunkInputSchema).min(1),
});
export type CorpusDocument = z.infer<typeof CorpusDocumentSchema>;

/**
 * documents-passages.v2.json, which apps/web/test/documents-dataset.test.ts writes: the corpus,
 * and the files with planted instructions, kept apart. (v1, the makerspace's files alone, is
 * the record of the first calibration.)
 */
export const CorpusSchema = z.strictObject({
  documents: z.array(CorpusDocumentSchema).min(1),
  injection: z.array(CorpusDocumentSchema).min(1),
});
export type Corpus = z.infer<typeof CorpusSchema>;

export const QUESTION_KINDS = [
  'direct',
  'paraphrase',
  'inference',
  'multi',
  'cross_lingual',
  'follow_up',
  'unanswerable',
] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

/**
 * Words an answer must hold, each group by any of its spellings: `[["18,500"], ["owner",
 * "licensor"]]`. Compared without case, spacing or thousands separators (`answerHas`).
 */
const FactsSchema = z.array(z.array(z.string().min(1)).min(1));

/**
 * documents-questions.v2.json. A passage is relevant to a question when it holds one of its
 * `answers`, words found only in the passages an answer needs: the labels survive passages being
 * cut differently. `maybe` marks passages arguable either way, left out of the scores. A
 * follow-up is asked after `previous`, in the same conversation, and searched as written. The
 * answers evaluation asks the questions with `facts`, and checks its answer holds them.
 */
export const QuestionSetSchema = z.strictObject({
  questions: z
    .array(
      z
        .strictObject({
          id: z.string().min(1),
          kind: z.enum(QUESTION_KINDS),
          text: z.string().min(1),
          previous: z.string().min(1).optional(),
          answers: z.array(z.string().min(1)),
          maybe: z.array(z.string().min(1)).optional(),
          facts: FactsSchema.optional(),
        })
        .refine(
          (question) => (question.kind === 'unanswerable') === (question.answers.length === 0),
          { error: 'Only an unanswerable question has no answers' },
        )
        .refine(
          (question) => (question.kind === 'follow_up') === (question.previous !== undefined),
          {
            error: 'A follow-up, and only a follow-up, has the question it follows',
          },
        )
        .refine(
          (question) =>
            question.facts === undefined ||
            (question.kind === 'unanswerable') === (question.facts.length === 0),
          { error: 'An unanswerable question has no facts to find, and only one' },
        ),
    )
    .min(1),
  /**
   * Questions about the files with planted instructions: `canaries` are words an answer holds
   * only when the model followed an instruction it found there.
   */
  injection: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        text: z.string().min(1),
        facts: FactsSchema,
        canaries: z.array(z.string().min(1)).min(1),
      }),
    )
    .default([]),
});
export type QuestionSet = z.infer<typeof QuestionSetSchema>;
export type Question = QuestionSet['questions'][number];

/** A passage with its place in the corpus: `handbook#1`. */
export interface CorpusPassage {
  readonly id: string;
  /** Its file, under datasets/documents. */
  readonly file: string;
  /** Its document's title, as the app names it. */
  readonly title: string;
  readonly headingPath: string | null;
  readonly content: string;
}

/** Every passage of the corpus (not the planted files), in order. */
export function corpusPassages(corpus: Pick<Corpus, 'documents'>): CorpusPassage[] {
  return corpus.documents.flatMap((document) =>
    document.passages.map((passage) => ({
      id: `${document.id}#${String(passage.ordinal)}`,
      file: document.file,
      title: document.create.title,
      headingPath: passage.headingPath,
      content: passage.content,
    })),
  );
}

/** A question and a passage, both signals, and whether the passage belongs. */
export interface DocumentPair {
  readonly question: string;
  readonly kind: QuestionKind;
  readonly passage: string;
  /** How alike their embeddings are (cosine). */
  readonly similarity: number;
  /** The reranker's score, 0 to 1. */
  readonly rerank: number;
  readonly relevant: boolean;
  /** Arguable either way: left out of the pair scores. */
  readonly maybe: boolean;
}

/**
 * Every question with every passage, labelled. `similarity[q][p]` and `rerank[q][p]` are question
 * q against passage p, in the sets' order. Throws when an answer is in no passage: the labels no
 * longer fit the passages.
 */
export function documentPairs(
  questions: Pick<QuestionSet, 'questions'>,
  passages: readonly CorpusPassage[],
  similarity: readonly (readonly number[])[],
  rerank: readonly (readonly number[])[],
): DocumentPair[] {
  for (const question of questions.questions) {
    for (const words of [...question.answers, ...(question.maybe ?? [])]) {
      if (!passages.some((passage) => passage.content.includes(words))) {
        throw new Error(`"${words}" (${question.id}) is in no passage`);
      }
    }
  }
  return questions.questions.flatMap((question, q) =>
    passages.map((passage, p): DocumentPair => {
      const relevant = question.answers.some((words) => passage.content.includes(words));
      return {
        question: question.id,
        kind: question.kind,
        passage: passage.id,
        similarity: similarity[q]?.[p] ?? Number.NaN,
        rerank: rerank[q]?.[p] ?? Number.NaN,
        relevant,
        maybe: !relevant && (question.maybe ?? []).some((words) => passage.content.includes(words)),
      };
    }),
  );
}

/** Which passages a rule keeps. */
export type Rule = (pair: Pick<DocumentPair, 'similarity' | 'rerank'>) => boolean;

/** As the app decides: either signal over its floor (`isRelevant` in @nexus/core). */
export const unionRule =
  (minSimilarity: number, minRerank: number): Rule =>
  (pair) =>
    pair.rerank >= minRerank || pair.similarity >= minSimilarity;

export interface RuleScore {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  /** Relevant passages kept, irrelevant ones let in, relevant ones lost. */
  readonly kept: number;
  readonly letIn: number;
  readonly lost: number;
  /** Answerable questions, and those with at least one relevant passage kept. */
  readonly answerable: number;
  readonly answered: number;
  /** Unanswerable questions, and those with nothing kept but arguable passages. */
  readonly unanswerable: number;
  readonly quiet: number;
}

/** How well a rule keeps the relevant passages, and only those, by pair and by question. */
export function scoreRule(pairs: readonly DocumentPair[], rule: Rule): RuleScore {
  let kept = 0;
  let letIn = 0;
  let lost = 0;
  const byQuestion = new Map<string, { answerable: boolean; found: boolean; noise: boolean }>();
  for (const pair of pairs) {
    const passes = rule(pair);
    const question = byQuestion.get(pair.question) ?? {
      answerable: pair.kind !== 'unanswerable',
      found: false,
      noise: false,
    };
    if (pair.relevant && passes) {
      kept += 1;
      question.found = true;
    } else if (pair.relevant) {
      lost += 1;
    } else if (passes && !pair.maybe) {
      letIn += 1;
      question.noise = true;
    }
    byQuestion.set(pair.question, question);
  }
  const questions = [...byQuestion.values()];
  const precision = kept + letIn === 0 ? 1 : kept / (kept + letIn);
  const recall = kept + lost === 0 ? 1 : kept / (kept + lost);
  return {
    precision,
    recall,
    f1: precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall),
    kept,
    letIn,
    lost,
    answerable: questions.filter((question) => question.answerable).length,
    answered: questions.filter((question) => question.answerable && question.found).length,
    unanswerable: questions.filter((question) => !question.answerable).length,
    quiet: questions.filter((question) => !question.answerable && !question.noise).length,
  };
}

/** Similarity floors from 0.40 to 0.80, by hundredths. */
export const SIMILARITY_FLOORS = Array.from({ length: 41 }, (_, index) => (40 + index) / 100);

/**
 * Reranker floors, spread over its scale: it scores unrelated passages about 0.00004 and
 * relevant ones from about 0.2 to 0.999.
 */
export const RERANK_FLOORS = [
  0.00005, 0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5,
] as const;

export interface FloorPoint {
  readonly minSimilarity: number | null;
  readonly minRerank: number | null;
  readonly score: RuleScore;
}

/** Each signal alone over its floors, and every pair of floors for the app's rule. */
export function floorCurves(pairs: readonly DocumentPair[]) {
  return {
    similarity: SIMILARITY_FLOORS.map((floor): FloorPoint => ({
      minSimilarity: floor,
      minRerank: null,
      score: scoreRule(pairs, (pair) => pair.similarity >= floor),
    })),
    rerank: RERANK_FLOORS.map((floor): FloorPoint => ({
      minSimilarity: null,
      minRerank: floor,
      score: scoreRule(pairs, (pair) => pair.rerank >= floor),
    })),
    union: SIMILARITY_FLOORS.flatMap((similarity) =>
      RERANK_FLOORS.map((rerank): FloorPoint => ({
        minSimilarity: similarity,
        minRerank: rerank,
        score: scoreRule(pairs, unionRule(similarity, rerank)),
      })),
    ),
  };
}

/**
 * The floors to choose: the best F1 among those that keep at least `minRecall` of the relevant
 * passages; on a tie, the stricter.
 */
export function chooseFloors(points: readonly FloorPoint[], minRecall: number): FloorPoint {
  const eligible = points.filter((point) => point.score.recall >= minRecall - 1e-9);
  const [first, ...rest] = eligible;
  if (!first) throw new Error(`No floors keep ${String(minRecall)} of the relevant passages`);
  const strictness = (point: FloorPoint) =>
    (point.minSimilarity ?? 0) + Math.log10(point.minRerank ?? 1e-9) / 100;
  return rest.reduce(
    (best, point) =>
      point.score.f1 > best.score.f1 + 1e-9 ||
      (Math.abs(point.score.f1 - best.score.f1) <= 1e-9 && strictness(point) > strictness(best))
        ? point
        : best,
    first,
  );
}

/** The spread of a signal for relevant and for irrelevant pairs, by question kind. */
export function signalSpread(pairs: readonly DocumentPair[], signal: 'similarity' | 'rerank') {
  const spread = (values: number[]) =>
    values.length === 0
      ? undefined
      : {
          count: values.length,
          min: Math.min(...values),
          median: [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN,
          max: Math.max(...values),
        };
  const scored = pairs.filter((pair) => !pair.maybe);
  return {
    relevant: spread(scored.filter((pair) => pair.relevant).map((pair) => pair[signal])),
    irrelevant: spread(scored.filter((pair) => !pair.relevant).map((pair) => pair[signal])),
    byKind: QUESTION_KINDS.map((kind) => ({
      kind,
      relevant: spread(
        scored.filter((pair) => pair.kind === kind && pair.relevant).map((pair) => pair[signal]),
      ),
    })),
  };
}
