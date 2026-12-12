import { cosineSimilarity, MEMORY_RANKING } from '@nexus/core';
import dataset from '@nexus/eval/datasets/memory-retrieval.v1.json';
import { retrievalSection } from '@nexus/eval/report';
import {
  bestThreshold,
  labelledPairs,
  RetrievalSetSchema,
  similaritySpread,
  thresholdCurve,
} from '@nexus/eval/retrieval';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { configuredProviders } from '../src/providers';
import { workersAiEmbedder } from '../src/providers/embeddings';

/**
 * The memory relevance floor (MEMORY_RANKING.minSimilarity), measured with the app's own
 * embedder on labelled question–memory pairs (packages/eval/datasets): a fact or an event is
 * used in an answer only when it is at least this alike the message. It prints the report,
 * for packages/eval/reports/memory-retrieval-<date>.md.
 */
describe('the memory relevance floor', () => {
  it.skipIf(!configuredProviders(env).has('workers-ai'))(
    'keeps the relevant memories and few others',
    async () => {
      const set = RetrievalSetSchema.parse(dataset);
      const embedder = workersAiEmbedder(env.AI, { timeoutMs: 60_000 });
      const memories = await embedder.embed(
        set.memories.map((memory) => memory.content),
        'document',
      );
      const queries = await embedder.embed(
        set.queries.map((query) => query.text),
        'query',
      );
      const pairs = labelledPairs(
        set,
        queries.vectors.map((query) =>
          memories.vectors.map((memory) => cosineSimilarity(query, memory)),
        ),
      );
      const curve = thresholdCurve(pairs);
      const current = curve.find((point) => point.threshold === MEMORY_RANKING.minSimilarity);
      if (!current) throw new Error('The floor is outside the curve');
      const date = new Date().toISOString().slice(0, 10);
      console.log(`# Memory retrieval evaluation, ${date}\n`);
      console.log(
        retrievalSection({
          model: embedder.id,
          dataset: 'memory-retrieval.v1',
          pairs: pairs.length,
          spread: similaritySpread(pairs),
          current,
          best: bestThreshold(curve),
          curve,
        }),
      );
      // As calibrated (packages/eval/reports): most relevant memories pass, few others do.
      expect(current.recall).toBeGreaterThanOrEqual(0.85);
      expect(current.precision).toBeGreaterThanOrEqual(0.6);
    },
  );
});
