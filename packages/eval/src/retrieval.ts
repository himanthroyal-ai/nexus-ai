import { MEMORY_KINDS } from '@nexus/shared';
import { z } from 'zod';

const KindSchema = z.enum(MEMORY_KINDS);

/** One user's memories and labelled questions, for calibrating the relevance floor. No file access: the API's live tests import it inside workerd. */
export const RetrievalSetSchema = z
  .strictObject({
    memories: z.array(
      z.strictObject({ id: z.string().min(1), kind: KindSchema, content: z.string().min(1) }),
    ),
    queries: z.array(
      z.strictObject({
        text: z.string().min(1),
        /** The memories an answer to it should use. */
        relevant: z.array(z.string()),
        /** Arguable either way: left out of the scores. */
        maybe: z.array(z.string()).optional(),
      }),
    ),
  })
  .superRefine((set, context) => {
    const ids = new Set(set.memories.map((memory) => memory.id));
    for (const query of set.queries) {
      for (const id of [...query.relevant, ...(query.maybe ?? [])]) {
        if (!ids.has(id)) context.addIssue({ code: 'custom', message: `Unknown memory ${id}` });
      }
    }
  });
export type RetrievalSet = z.infer<typeof RetrievalSetSchema>;

/** A question and a memory, how alike their embeddings are, and whether the memory belongs. */
export interface LabelledPair {
  readonly query: string;
  readonly memory: string;
  readonly similarity: number;
  readonly relevant: boolean;
}

/**
 * Every question with every memory, labelled, leaving out the pairs marked "maybe".
 * `similarities[q][m]` is question q against memory m, in the set's order.
 */
export function labelledPairs(
  set: RetrievalSet,
  similarities: readonly (readonly number[])[],
): LabelledPair[] {
  return set.queries.flatMap((query, q) =>
    set.memories.flatMap((memory, m): LabelledPair[] =>
      query.maybe?.includes(memory.id)
        ? []
        : [
            {
              query: query.text,
              memory: memory.id,
              similarity: similarities[q]?.[m] ?? Number.NaN,
              relevant: query.relevant.includes(memory.id),
            },
          ],
    ),
  );
}

export interface ThresholdPoint {
  readonly threshold: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  /** Relevant memories kept, irrelevant ones let in, relevant ones lost. */
  readonly kept: number;
  readonly letIn: number;
  readonly lost: number;
}

/** Precision and recall of "similarity ≥ threshold" for each threshold from `from` to `to`. */
export function thresholdCurve(
  pairs: readonly LabelledPair[],
  from = 0.5,
  to = 0.9,
  step = 0.01,
): ThresholdPoint[] {
  const points: ThresholdPoint[] = [];
  for (let at = from; at <= to + 1e-9; at += step) {
    const threshold = Math.round(at * 100) / 100;
    let kept = 0;
    let letIn = 0;
    let lost = 0;
    for (const pair of pairs) {
      const passes = pair.similarity >= threshold;
      if (pair.relevant && passes) kept += 1;
      else if (pair.relevant) lost += 1;
      else if (passes) letIn += 1;
    }
    const precision = kept + letIn === 0 ? 1 : kept / (kept + letIn);
    const recall = kept + lost === 0 ? 1 : kept / (kept + lost);
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    points.push({ threshold, precision, recall, f1, kept, letIn, lost });
  }
  return points;
}

/** The threshold with the best F1; on a tie, the stricter (it lets in less). */
export function bestThreshold(curve: readonly ThresholdPoint[]): ThresholdPoint {
  const [first, ...rest] = curve;
  if (!first) throw new Error('No thresholds to choose from');
  return rest.reduce(
    (best, point) =>
      point.f1 > best.f1 + 1e-9 ||
      (Math.abs(point.f1 - best.f1) <= 1e-9 && point.threshold > best.threshold)
        ? point
        : best,
    first,
  );
}

/** The spread of similarities for relevant and for irrelevant pairs. */
export function similaritySpread(pairs: readonly LabelledPair[]) {
  const spread = (values: number[]) => ({
    count: values.length,
    min: Math.min(...values),
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    max: Math.max(...values),
  });
  return {
    relevant: spread(pairs.filter((pair) => pair.relevant).map((pair) => pair.similarity)),
    irrelevant: spread(pairs.filter((pair) => !pair.relevant).map((pair) => pair.similarity)),
  };
}
