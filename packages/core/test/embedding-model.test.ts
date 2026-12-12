import { describe, expect, it } from 'vitest';
import {
  cosineSimilarity,
  EMBEDDING_STANDARD,
  embeddingInput,
  embeddingNeurons,
  estimateEmbeddingTokens,
  hashEmbedding,
  normalize,
} from '../src';

const length = (vector: readonly number[]) => Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));

describe('embeddingInput', () => {
  it("adds EmbeddingGemma's prefixes for a query and for a document", () => {
    expect(embeddingInput('  what do I drink? ', 'query')).toBe(
      'task: search result | query: what do I drink?',
    );
    expect(embeddingInput('I like green tea', 'document')).toBe(
      'title: none | text: I like green tea',
    );
    expect(embeddingInput('Brews', 'document', ' Tea notes ')).toBe(
      'title: Tea notes | text: Brews',
    );
    expect(embeddingInput('Brews', 'document', '   ')).toBe('title: none | text: Brews');
  });
});

describe('vectors', () => {
  it('scales to unit length, and leaves a zero vector alone', () => {
    expect(normalize([3, 4])).toEqual([0.6, 0.8]);
    expect(normalize([0, 0])).toEqual([0, 0]);
  });

  it('measures cosine similarity, 0 for a zero vector or a length mismatch', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 2])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 1], [-1, -1])).toBeCloseTo(-1);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
  });

  it("prices tokens at Workers AI's rate", () => {
    expect(embeddingNeurons(1_000_000)).toBe(EMBEDDING_STANDARD.neuronsPerMillionTokens);
    expect(embeddingNeurons(25)).toBeCloseTo(0.00385);
    expect(estimateEmbeddingTokens(['hello there', 'tea'])).toBeGreaterThan(1);
  });
});

describe('hashEmbedding (the offline stand-in)', () => {
  const embed = (text: string) => hashEmbedding(text);

  it('gives the same unit vector of the standard size for the same text', () => {
    const vector = embed('My favourite colour is teal');
    expect(vector).toHaveLength(EMBEDDING_STANDARD.dimensions);
    expect(length(vector)).toBeCloseTo(1);
    expect(embed('My favourite colour is teal')).toEqual(vector);
    expect(embed('my FAVOURITE colour, is teal!')).toEqual(vector);
  });

  it('finds texts that share words alike, and others not', () => {
    const memory = embed('My favourite colour is teal');
    expect(cosineSimilarity(memory, embed('What is my favourite colour?'))).toBeGreaterThan(0.5);
    expect(cosineSimilarity(memory, embed('favourite colours'))).toBeGreaterThan(0.5);
    expect(cosineSimilarity(memory, embed('I work as a nurse in Pune'))).toBeLessThan(0.2);
  });

  it('ignores words that say nothing, and gives an empty text a zero vector', () => {
    expect(length(embed('What is it? I am, you are.'))).toBe(0);
    expect(cosineSimilarity(embed(''), embed('teal'))).toBe(0);
  });
});
