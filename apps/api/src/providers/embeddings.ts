import {
  ChatModelError,
  EMBEDDING_STANDARD,
  embeddingInput,
  embeddingNeurons,
  estimateEmbeddingTokens,
  hashEmbedding,
  normalize,
  type EmbeddingModel,
  type Embeddings,
} from '@nexus/core';
import { z } from 'zod';
import { workersAiError, type WorkersAiBinding } from './workers-ai';

/** Texts per call: a turn embeds one message, a memory extraction a handful. */
const BATCH_SIZE = 32;

/**
 * How long one call may take. A turn waits for its message's embedding and then goes on without
 * memories (ARCHITECTURE §12), so this stays short.
 */
export const EMBEDDING_TIMEOUT_MS = 3_000;

/** The id the offline stand-in stores with its vectors, so they are never mistaken for real ones. */
export const OFFLINE_EMBEDDING_ID = `offline-hash@${String(EMBEDDING_STANDARD.dimensions)}`;

/** What Workers AI returns for EmbeddingGemma 2 (checked live on 2026-12-12). */
const ResponseSchema = z.object({
  data: z.array(
    z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number()) }),
  ),
  usage: z
    .object({
      prompt_tokens: z.number().nonnegative().optional(),
      neurons: z.number().nonnegative().optional(),
    })
    .optional(),
});

export interface EmbedderOptions {
  readonly timeoutMs?: number;
  /** Replaced in tests. */
  readonly now?: () => number;
}

/**
 * EmbeddingGemma 2 through the Worker's `AI` binding, free within the account's daily neurons
 * (FREE_TIER_MATRIX §2.3). The model cuts its vectors to 512 dimensions itself; they are
 * normalized again here, so every stored vector has unit length.
 */
export function workersAiEmbedder(
  ai: WorkersAiBinding,
  options: EmbedderOptions = {},
): EmbeddingModel {
  const timeoutMs = options.timeoutMs ?? EMBEDDING_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  return {
    id: EMBEDDING_STANDARD.id,
    provider: 'workers-ai',
    dimensions: EMBEDDING_STANDARD.dimensions,
    async embed(texts, purpose, signal, titles) {
      const vectors: (readonly number[])[] = [];
      let tokens = 0;
      let neurons = 0;
      for (let start = 0; start < texts.length; start += BATCH_SIZE) {
        const inputs = texts
          .slice(start, start + BATCH_SIZE)
          .map((text, index) => embeddingInput(text, purpose, titles?.[start + index]));
        const batch = await runBatch(ai, inputs, { signal, timeoutMs, now });
        vectors.push(...batch.vectors);
        tokens += batch.tokens;
        neurons += batch.neurons;
      }
      return { vectors, tokens, neurons };
    },
  };
}

async function runBatch(
  ai: WorkersAiBinding,
  inputs: readonly string[],
  options: { signal: AbortSignal | undefined; timeoutMs: number; now: () => number },
): Promise<Embeddings> {
  const { signal } = options;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  let result: unknown;
  try {
    result = await ai.run(
      EMBEDDING_STANDARD.model,
      { input: inputs, dimensions: EMBEDDING_STANDARD.dimensions },
      { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
    );
  } catch (error) {
    if (signal?.aborted) {
      throw new ChatModelError('cancelled', 'The embedding was cancelled', { cause: error });
    }
    if (timeout.aborted) {
      throw new ChatModelError('timeout', 'Workers AI did not embed in time', { cause: error });
    }
    throw workersAiError(error, options.now());
  }

  const parsed = ResponseSchema.safeParse(result);
  if (!parsed.success || parsed.data.data.length !== inputs.length) {
    throw new ChatModelError('bad_response', 'Workers AI returned unexpected embeddings');
  }
  const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index);
  const vectors = ordered.map((item, position) => {
    const { embedding } = item;
    if (
      item.index !== position ||
      embedding.length !== EMBEDDING_STANDARD.dimensions ||
      !embedding.every((value) => Number.isFinite(value))
    ) {
      throw new ChatModelError('bad_response', 'Workers AI returned an unexpected embedding');
    }
    return normalize(embedding);
  });
  const tokens = parsed.data.usage?.prompt_tokens ?? estimateEmbeddingTokens(inputs);
  return { vectors, tokens, neurons: parsed.data.usage?.neurons ?? embeddingNeurons(tokens) };
}

/**
 * The offline stand-in (`hashEmbedding`) for tests and `pnpm preview`: no provider is called,
 * and texts that share words come out alike. It takes the texts as written, without prefixes.
 */
export function offlineEmbedder(): EmbeddingModel {
  return {
    id: OFFLINE_EMBEDDING_ID,
    provider: 'scripted',
    dimensions: EMBEDDING_STANDARD.dimensions,
    embed(texts) {
      return Promise.resolve({
        vectors: texts.map((text) => hashEmbedding(text)),
        tokens: estimateEmbeddingTokens(texts),
        neurons: 0,
      });
    },
  };
}

/**
 * The embedder this Worker uses: the offline stand-in alongside the offline chat models
 * (development and tests only), Workers AI when its binding is on, otherwise none, and memory
 * then waits (ARCHITECTURE §12). `options` apply to Workers AI.
 */
export function embedderFor(
  env: Cloudflare.Env,
  options: EmbedderOptions = {},
): EmbeddingModel | undefined {
  if (env.CHAT_MODEL === 'scripted') {
    if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'test') {
      throw new Error('The offline embedder is refused outside development and tests');
    }
    return offlineEmbedder();
  }
  return env.WORKERS_AI === 'off' ? undefined : workersAiEmbedder(env.AI, options);
}
