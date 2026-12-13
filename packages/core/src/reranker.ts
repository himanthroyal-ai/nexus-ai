/**
 * The standard reranker (ARCHITECTURE §9): BGE reranker base on Workers AI. It reads a question
 * and a passage together, which judges relevance better than comparing their embeddings.
 * Checked live on 2026-12-12:
 * - scores run from 0 to 1, and a passage unrelated to the question scores about 0.00004;
 * - it was trained on English and Chinese, yet it put the right passage first in Hindi, Tamil,
 *   German, French and Spanish too, and across Hindi and English (Spanish scored lower: 0.09);
 * - it reads about the first 512 tokens of the question and passage together, and each call
 *   is billed as that many tokens for every passage, up to the longest one;
 * - a passage that answers only by inference ("reference copies can't be borrowed" for "can I
 *   take the guide home?") can score as low as an unrelated one, so its score alone never
 *   decides what is relevant (see DOCUMENT_RETRIEVAL).
 */
export const RERANKER_STANDARD = {
  model: '@cf/baai/bge-reranker-base',
  id: 'bge-reranker-base',
  /** Workers AI's price (FREE_TIER_MATRIX §2.3). */
  neuronsPerMillionTokens: 283,
  /** What it reads of a question and a passage together. */
  maxInputTokens: 512,
} as const;

export interface Reranked {
  /** One score per passage, in the order given: from 0 (unrelated) to 1. */
  readonly scores: readonly number[];
  /** Tokens the provider billed, or an estimate. */
  readonly tokens: number;
  /** What the call used of Workers AI's daily allowance. */
  readonly neurons: number;
}

/**
 * Scores how well passages answer a question (ARCHITECTURE §3's `Reranker` port). Its failures
 * are `ChatModelError`s: the same providers, the same codes.
 */
export interface Reranker {
  /** As in `model_usage.model_id`, e.g. `bge-reranker-base`. */
  readonly id: string;
  /** Who runs it, as in `model_usage.provider_id`: `workers-ai`, or `scripted` offline. */
  readonly provider: string;
  rerank(query: string, passages: readonly string[], signal?: AbortSignal): Promise<Reranked>;
}

/** What reranking this many tokens costs, when the provider doesn't say. */
export function rerankNeurons(tokens: number): number {
  return (tokens * RERANKER_STANDARD.neuronsPerMillionTokens) / 1_000_000;
}

/** Words too common to say what a question is about, for the offline stand-in. */
const COMMON = new Set(
  (
    'a about an and are as at be but by can do does for from has have how i in is it its me my ' +
    'of on or our so that the their them they this to was we what when where which who why ' +
    'will with you your'
  ).split(' '),
);

/**
 * The offline stand-in's score, for tests and `pnpm preview`: the share of the question's words
 * found in the passage. It knows nothing of meaning, and production never uses it.
 */
export function overlapScore(query: string, passage: string): number {
  const words = (text: string) =>
    new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
        (word) => word.length > 1 && !COMMON.has(word),
      ),
    );
  const asked = words(query);
  if (asked.size === 0) return 0;
  const found = words(passage);
  let shared = 0;
  for (const word of asked) if (found.has(word)) shared += 1;
  return shared / asked.size;
}
