import type { EmbeddingModel } from '@nexus/core';
import type { SideCall } from '../db/system-repo';
import type { QueryVector } from '../db/turn-repo';
import { log, serializeError } from '../log';

/**
 * How long a turn waits for its message's embedding before it goes on without memories
 * (ARCHITECTURE §12). For a new message it runs beside the reading of the models' state, so it
 * rarely adds to the wait.
 */
export const QUERY_EMBEDDING_TIMEOUT_MS = 1_500;

/**
 * With Docs on, a turn waits longer: without the embedding, the documents are searched by their
 * words alone, which misses passages that say the same in other words or in another language.
 * Measured against Workers AI from `wrangler dev` (2026-12-12): 0.45 to 1.3 s, sometimes more.
 */
export const DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS = 3_000;

/** The message's embedding, and the call that made it (for model_usage). */
export interface QueryEmbedding extends QueryVector {
  readonly call: SideCall;
}

/**
 * Embeds what the user asked, to look up their memories and search their documents with. Never
 * fails: without an embedding the answer has no memories and searches its documents by their
 * words alone, and the log says why.
 */
export async function embedQuery(
  embedder: EmbeddingModel,
  text: string,
  traceId: string,
  options: { readonly timeoutMs?: number; readonly now?: () => number } = {},
): Promise<QueryEmbedding | undefined> {
  const now = options.now ?? Date.now;
  const started = now();
  try {
    const result = await embedder.embed(
      [text],
      'query',
      AbortSignal.timeout(options.timeoutMs ?? QUERY_EMBEDDING_TIMEOUT_MS),
    );
    const vector = result.vectors[0];
    if (!vector) return undefined;
    return {
      vector,
      model: embedder.id,
      call: {
        purpose: 'embed',
        provider: embedder.provider,
        model: embedder.id,
        inputTokens: result.tokens,
        outputTokens: 0,
        latencyMs: now() - started,
        outcome: 'ok',
      },
    };
  } catch (error) {
    log('warn', 'query_embedding_failed', { traceId, error: serializeError(error) });
    return undefined;
  }
}
