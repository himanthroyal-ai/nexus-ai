import {
  ChatModelError,
  estimateTokens,
  overlapScore,
  RERANKER_STANDARD,
  rerankNeurons,
  type Reranked,
  type Reranker,
} from '@nexus/core';
import { z } from 'zod';
import { workersAiError, type WorkersAiBinding } from './workers-ai';

/**
 * How long reranking may take. The answer waits for it, then goes on in the search's order
 * (ARCHITECTURE §12). Measured on 2026-12-12: 0.4–0.6 s for 20 passages, 1–1.3 s cold.
 */
export const RERANK_TIMEOUT_MS = 2_500;

/** The id the offline stand-in records, so its calls are never mistaken for real ones. */
export const OFFLINE_RERANKER_ID = 'offline-overlap';

/** What Workers AI returns for the BGE reranker (checked live on 2026-12-12). */
const ResponseSchema = z.object({
  response: z.array(
    z.object({ id: z.number().int().nonnegative(), score: z.number().min(0).max(1) }),
  ),
  meta: z
    .object({
      cost_metric_value_1: z.number().nonnegative().optional(),
      neurons: z.number().nonnegative().optional(),
    })
    .optional(),
});

export interface RerankerOptions {
  readonly timeoutMs?: number;
  /** Replaced in tests. */
  readonly now?: () => number;
}

/**
 * The BGE reranker through the Worker's `AI` binding, free within the account's daily neurons
 * (FREE_TIER_MATRIX §2.3): about 3 neurons for 20 passages.
 */
export function workersAiReranker(ai: WorkersAiBinding, options: RerankerOptions = {}): Reranker {
  const timeoutMs = options.timeoutMs ?? RERANK_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  return {
    id: RERANKER_STANDARD.id,
    provider: 'workers-ai',
    async rerank(query, passages, signal) {
      if (passages.length === 0) return { scores: [], tokens: 0, neurons: 0 };
      const timeout = AbortSignal.timeout(timeoutMs);
      let result: unknown;
      try {
        result = await ai.run(
          RERANKER_STANDARD.model,
          { query, contexts: passages.map((text) => ({ text })) },
          { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
        );
      } catch (error) {
        if (signal?.aborted) {
          throw new ChatModelError('cancelled', 'The reranking was cancelled', { cause: error });
        }
        if (timeout.aborted) {
          throw new ChatModelError('timeout', 'Workers AI did not rerank in time', {
            cause: error,
          });
        }
        throw workersAiError(error, now());
      }
      const parsed = ResponseSchema.safeParse(result);
      if (!parsed.success) {
        throw new ChatModelError('bad_response', 'Workers AI returned unexpected scores');
      }
      const scores = passages.map(() => Number.NaN);
      for (const { id, score } of parsed.data.response) {
        if (id < scores.length) scores[id] = score;
      }
      if (scores.some((score) => Number.isNaN(score))) {
        throw new ChatModelError('bad_response', 'Workers AI left passages unscored');
      }
      const tokens = parsed.data.meta?.cost_metric_value_1 ?? estimatedTokens(query, passages);
      return { scores, tokens, neurons: parsed.data.meta?.neurons ?? rerankNeurons(tokens) };
    },
  };
}

/** As Workers AI bills it: every passage, with the question, as long as the longest. */
function estimatedTokens(query: string, passages: readonly string[]): number {
  const longest = Math.max(...passages.map((text) => estimateTokens(`${query} ${text}`)));
  return passages.length * Math.min(longest, RERANKER_STANDARD.maxInputTokens);
}

/**
 * The offline stand-in (`overlapScore`) for tests and `pnpm preview`: no provider is called,
 * and a passage scores the share of the question's words it holds.
 */
export function offlineReranker(): Reranker {
  return {
    id: OFFLINE_RERANKER_ID,
    provider: 'scripted',
    rerank(query, passages): Promise<Reranked> {
      return Promise.resolve({
        scores: passages.map((text) => overlapScore(query, text)),
        tokens: passages.length === 0 ? 0 : estimatedTokens(query, passages),
        neurons: 0,
      });
    },
  };
}

/**
 * The reranker this Worker uses: the offline stand-in alongside the offline chat models
 * (development and tests only), Workers AI when its binding is on, otherwise none, and passages
 * keep the search's order (ARCHITECTURE §12).
 */
export function rerankerFor(
  env: Cloudflare.Env,
  options: RerankerOptions = {},
): Reranker | undefined {
  if (env.CHAT_MODEL === 'scripted') {
    if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'test') {
      throw new Error('The offline reranker is refused outside development and tests');
    }
    return offlineReranker();
  }
  return env.WORKERS_AI === 'off' ? undefined : workersAiReranker(env.AI, options);
}
