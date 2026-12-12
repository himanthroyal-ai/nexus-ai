import { cosineSimilarity, MODELS, type ChatChunk } from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { chatModelFor, configuredProviders } from '../src/providers';
import { workersAiEmbedder } from '../src/providers/embeddings';
import { collect, textOf } from '../test/helpers/chat';

/**
 * Each configured provider answers a tiny question for real, through the same adapter the app
 * uses, and its stream keeps the contract the fakes in test/ assume: text, a finish reason and
 * usage. A provider that isn't set up is skipped, and says so.
 */
const configured = configuredProviders(env);

describe.each(MODELS.map((entry) => [entry.id, entry] as const))('%s', (_id, entry) => {
  it.skipIf(!configured.has(entry.provider))('streams a short answer with usage', async () => {
    const model = chatModelFor(entry, env);
    if (!model) throw new Error(`${entry.id} could not be built`);
    const started = Date.now();
    const { chunks, error } = await collect(
      model.stream(
        {
          messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }],
          maxOutputTokens: 512,
        },
        AbortSignal.timeout(90_000),
      ),
    );
    const text = textOf(chunks).trim();
    const usage = chunks.findLast(
      (chunk): chunk is Extract<ChatChunk, { type: 'usage' }> => chunk.type === 'usage',
    );
    console.log(
      `${entry.id}: ${error ? `failed (${error.code}${error.providerCode ? `, ${error.providerCode}` : ''})` : `"${text.slice(0, 40)}"`}` +
        ` in ${String(Date.now() - started)} ms; ${String(chunks.filter((c) => c.type === 'text').length)} text chunks;` +
        ` usage ${usage ? `${String(usage.inputTokens)} in / ${String(usage.outputTokens)} out` : 'none'}`,
    );
    expect(error).toBeUndefined();
    expect(text.toLowerCase()).toContain('pong');
    expect(chunks.some((chunk) => chunk.type === 'finish')).toBe(true);
    expect(usage?.inputTokens).toBeGreaterThan(0);
    expect(usage?.outputTokens).toBeGreaterThan(0);
  });
});

/** One model per configured provider: the first the registry lists. */
const firstOfEachProvider = MODELS.filter(
  (entry, index) => MODELS.findIndex((other) => other.provider === entry.provider) === index,
);

describe.each(firstOfEachProvider.map((entry) => [entry.provider, entry] as const))(
  '%s',
  (_provider, entry) => {
    const run = it.skipIf(!configured.has(entry.provider));

    run('streams a longer answer in pieces, as it is written', async () => {
      const model = chatModelFor(entry, env);
      if (!model) throw new Error(`${entry.id} could not be built`);
      const arrivals: number[] = [];
      const chunks: ChatChunk[] = [];
      for await (const chunk of model.stream(
        {
          messages: [
            { role: 'user', content: 'Write the numbers from 1 to 60 as words, one per line.' },
          ],
          maxOutputTokens: 1_500,
        },
        AbortSignal.timeout(90_000),
      )) {
        chunks.push(chunk);
        if (chunk.type === 'text') arrivals.push(Date.now());
      }
      const text = textOf(chunks).toLowerCase();
      const first = arrivals.at(0) ?? 0;
      const last = arrivals.at(-1) ?? 0;
      console.log(
        `${entry.id}: ${String(arrivals.length)} text chunks over ${String(last - first)} ms`,
      );
      expect(text).toContain('sixty');
      expect(arrivals.length).toBeGreaterThan(3);
      expect(last).toBeGreaterThan(first);
    });

    run('stops at the answer limit it is given', async () => {
      const model = chatModelFor(entry, env);
      if (!model) throw new Error(`${entry.id} could not be built`);
      const { chunks, error } = await collect(
        model.stream(
          {
            messages: [{ role: 'user', content: 'Write a 600-word story about the sea.' }],
            maxOutputTokens: 300,
          },
          AbortSignal.timeout(90_000),
        ),
      );
      const finish = chunks.findLast((chunk) => chunk.type === 'finish');
      const usage = chunks.findLast(
        (chunk): chunk is Extract<ChatChunk, { type: 'usage' }> => chunk.type === 'usage',
      );
      console.log(
        `${entry.id}: limit 300, finish ${finish?.type === 'finish' ? finish.reason : 'none'},` +
          ` ${String(usage?.outputTokens)} output tokens, ${String(textOf(chunks).length)} characters`,
      );
      expect(error).toBeUndefined();
      expect(finish).toEqual({ type: 'finish', reason: 'length' });
      expect(usage?.outputTokens).toBeLessThanOrEqual(300);
    });
  },
);

describe('workers-ai embeddings', () => {
  it.skipIf(!configured.has('workers-ai'))(
    'embed a question nearer to the memory that answers it',
    async () => {
      const embedder = workersAiEmbedder(env.AI);
      const started = Date.now();
      const [query] = (await embedder.embed(['What do I like to drink?'], 'query')).vectors;
      const documents = await embedder.embed(
        ['I like green tea', 'I work as a nurse in Pune'],
        'document',
      );
      const [related, unrelated] = documents.vectors;
      if (!query || !related || !unrelated) throw new Error('A vector is missing');
      const near = cosineSimilarity(query, related);
      const far = cosineSimilarity(query, unrelated);
      console.log(
        `embeddinggemma-2@512: ${String(Date.now() - started)} ms; similarity ${near.toFixed(3)}` +
          ` (related) vs ${far.toFixed(3)} (unrelated); ${String(documents.tokens)} tokens,` +
          ` ${documents.neurons.toFixed(5)} neurons`,
      );
      for (const vector of [query, related, unrelated]) {
        expect(vector).toHaveLength(512);
        expect(Math.hypot(...vector)).toBeCloseTo(1, 3);
      }
      expect(near).toBeGreaterThan(far + 0.1);
      expect(documents.neurons).toBeGreaterThan(0);
    },
  );
});
