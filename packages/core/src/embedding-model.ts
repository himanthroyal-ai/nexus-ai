import { estimateTokens } from './conversation/tokens';

/**
 * The standard embedding (DATABASE_DESIGN §3.4): EmbeddingGemma 2 on Workers AI at 512
 * dimensions (Matryoshka truncation), unit length, stored as `halfvec(512)`. Every stored vector
 * records `id`, so a later change of model shows row by row.
 */
export const EMBEDDING_STANDARD = {
  model: '@cf/google/embeddinggemma-2',
  dimensions: 512,
  id: 'embeddinggemma-2@512',
  /** Workers AI's price (FREE_TIER_MATRIX §2.3). */
  neuronsPerMillionTokens: 154,
  /** The most tokens one input may hold. */
  maxInputTokens: 8_192,
} as const;

/** A search query, or a text to be found later (a memory, a document passage). */
export type EmbeddingPurpose = 'query' | 'document';

export interface Embeddings {
  /** One unit-length vector per text, in the order given. */
  readonly vectors: readonly (readonly number[])[];
  /** Tokens the provider counted, or an estimate. */
  readonly tokens: number;
  /** What the call used of Workers AI's daily allowance. */
  readonly neurons: number;
}

/**
 * Turns texts into vectors that can be compared (ARCHITECTURE §3's `EmbeddingModel` port). Its
 * failures are `ChatModelError`s: the same providers, the same codes.
 */
export interface EmbeddingModel {
  /** Stored with every vector (`embedding_model`), e.g. `embeddinggemma-2@512`. */
  readonly id: string;
  /** Who runs it, as in `model_usage.provider_id`: `workers-ai`, or `scripted` offline. */
  readonly provider: string;
  readonly dimensions: number;
  /**
   * Texts as written: each implementation adds what its model expects. `titles`, for documents:
   * each text's title (its document's), or none.
   */
  embed(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
    signal?: AbortSignal,
    titles?: readonly (string | null)[],
  ): Promise<Embeddings>;
}

/**
 * The text EmbeddingGemma is given, as its model page prescribes: a query to search with, or a
 * document to be found, with its title ("none" without one).
 */
export function embeddingInput(
  text: string,
  purpose: EmbeddingPurpose,
  title?: string | null,
): string {
  const clean = text.trim();
  if (purpose === 'query') return `task: search result | query: ${clean}`;
  const name = title?.trim();
  return `title: ${name !== undefined && name !== '' ? name : 'none'} | text: ${clean}`;
}

/** The vector scaled to unit length; a zero vector stays zero. */
export function normalize(vector: readonly number[]): number[] {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum);
  return length === 0 ? vector.map(() => 0) : vector.map((value) => value / length);
}

/** How alike two vectors are, from −1 to 1; 0 when either is zero or their lengths differ. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
}

/** What embedding this many tokens costs, when the provider doesn't say. */
export function embeddingNeurons(tokens: number): number {
  return (tokens * EMBEDDING_STANDARD.neuronsPerMillionTokens) / 1_000_000;
}

/** Tokens for texts the provider didn't count. */
export function estimateEmbeddingTokens(texts: readonly string[]): number {
  return texts.reduce((sum, text) => sum + estimateTokens(text), 0);
}

/** Words too common to say what a text is about. */
const STOPWORDS = new Set(
  (
    'a about am an and are as at be been but by can could did do does for from had has have how ' +
    'i im in is it its me my of on or our please so that the their them they this to was we ' +
    'were what when where which who why will with would you your'
  ).split(' '),
);

/** Weight of each three-letter piece of a word, against 1 for the whole word. */
const PIECE_WEIGHT = 0.3;

/**
 * An offline stand-in for the embedding model, for tests and `pnpm preview`: each word, and its
 * three-letter pieces, is hashed into one of `dimensions` buckets. Texts that share words come
 * out alike; it knows nothing of meaning (no synonyms), and production never uses it.
 */
export function hashEmbedding(
  text: string,
  dimensions: number = EMBEDDING_STANDARD.dimensions,
): number[] {
  const vector: number[] = new Array<number>(dimensions).fill(0);
  const add = (feature: string, weight: number) => {
    const hash = fnv1a(feature);
    const sign = fnv1a(`#${feature}`) % 2 === 0 ? 1 : -1;
    vector[hash % dimensions] = (vector[hash % dimensions] ?? 0) + sign * weight;
  };
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (STOPWORDS.has(raw) || raw.length < 2) continue;
    // A plural counts as its singular: "colours" is about "colour".
    const word =
      raw.length > 3 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
    add(word, 1);
    const padded = `^${word}$`;
    for (let index = 0; index + 3 <= padded.length; index += 1) {
      add(padded.slice(index, index + 3), PIECE_WEIGHT);
    }
  }
  return normalize(vector);
}

/** FNV-1a, 32 bits: a quick, well-spread hash for short strings. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
