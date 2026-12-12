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

/** The message's embedding, and the call that made it (for model_usage). */
export interface QueryEmbedding extends QueryVector {
  readonly call: SideCall;
}

/**
 * Embeds what the user asked, to look up their memories with. Never fails: without an
 * embedding the answer simply has no memories, and the log says why.
 */
export async function embedQuery(
  embedder: EmbeddingModel,
  text: string,
  traceId: string,
  now: () => number = Date.now,
): Promise<QueryEmbedding | undefined> {
  const started = now();
  try {
    const result = await embedder.embed(
      [text],
      'query',
      AbortSignal.timeout(QUERY_EMBEDDING_TIMEOUT_MS),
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
    log('warn', 'memory_lookup_skipped', { traceId, error: serializeError(error) });
    return undefined;
  }
}
