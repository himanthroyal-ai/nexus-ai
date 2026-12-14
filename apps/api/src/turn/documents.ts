import {
  DOCUMENT_RETRIEVAL,
  isChatModelError,
  rankPassages,
  rerankInput,
  type FoundPassage,
  type RankedPassage,
  type Reranker,
  type RetrievalOutcome,
} from '@nexus/core';
import type { SideCall } from '../db/system-repo';
import type { DocumentSearch, TurnRepo } from '../db/turn-repo';
import { log, serializeError } from '../log';

/** How long a turn waits for the search, before it answers without the documents. */
export const DOCUMENT_SEARCH_TIMEOUT_MS = 3_000;

/**
 * What the reranker reads of a long message: its start and its end, where the question
 * usually is. It reads about 512 tokens of the message and each passage together.
 */
const RERANK_QUERY_CHARS = { start: 200, end: 300 } as const;

/** What searching the user's documents came to, for the answer's prompt (ARCHITECTURE §9). */
export interface Retrieval {
  readonly outcome: RetrievalOutcome;
  /** The relevant passages, best first. */
  readonly passages: readonly RankedPassage[];
  /** How many passages the search returned. */
  readonly found: number;
  /** The search had no embedding of the message, so it matched words only (ARCHITECTURE §13). */
  readonly wordsOnly?: boolean | undefined;
  /** The reranker's call, for model_usage; absent when it didn't run. */
  readonly call?: SideCall | undefined;
}

/**
 * Searches the user's documents for a message. Never fails: without passages (undefined) the
 * answer says the documents couldn't be searched, and the log says why.
 */
export async function findPassages(
  turns: Pick<TurnRepo, 'searchDocuments'>,
  search: DocumentSearch,
  traceId: string,
): Promise<FoundPassage[] | undefined> {
  try {
    return await turns.searchDocuments(search, AbortSignal.timeout(DOCUMENT_SEARCH_TIMEOUT_MS));
  } catch (error) {
    log('warn', 'document_search_failed', { traceId, error: serializeError(error) });
    return undefined;
  }
}

/** The message as the reranker reads it: whole, or its start and end when it is long. */
export function rerankQuery(message: string): string {
  const text = message.trim();
  const { start, end } = RERANK_QUERY_CHARS;
  if (text.length <= start + end) return text;
  return `${text.slice(0, start).trimEnd()} … ${text.slice(-end).trimStart()}`;
}

/**
 * The relevant passages, best first: the reranker scores what the search found, and the
 * relevance floor keeps what is about the message (`rankPassages`). Never fails: without the
 * reranker the search's order stands, and the log says why.
 */
export async function judgePassages(
  reranker: Reranker | undefined,
  message: string,
  found: readonly FoundPassage[] | undefined,
  options: { readonly traceId: string; readonly embedded: boolean; readonly now: () => number },
): Promise<Retrieval> {
  if (found === undefined) return { outcome: 'unavailable', passages: [], found: 0 };
  if (found.length === 0) {
    // With an embedding, the search returns the nearest passages however far they are: none
    // means no document was ready to search.
    return options.embedded
      ? { outcome: 'no_documents', passages: [], found: 0 }
      : { outcome: 'nothing_relevant', passages: [], found: 0, wordsOnly: true };
  }
  const reranked =
    reranker && (await rerankScores(reranker, message, found.map(rerankInput), options));
  const scores = reranked?.scores;
  const call = reranked?.call;
  const passages = rankPassages(found, scores);
  return {
    outcome: passages.length > 0 ? 'found' : 'nothing_relevant',
    passages,
    found: found.length,
    call,
    ...(!options.embedded && { wordsOnly: true }),
  };
}

/**
 * Scores passages against a message with the reranker. Never fails: without scores (undefined)
 * the caller keeps its own order, and the log says why. The call is returned for model_usage.
 */
export async function rerankScores(
  reranker: Reranker,
  message: string,
  passages: readonly string[],
  options: {
    readonly traceId: string;
    readonly now: () => number;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<{ readonly scores: readonly number[] | undefined; readonly call: SideCall }> {
  const started = options.now();
  try {
    const reranked = await reranker.rerank(rerankQuery(message), passages, options.signal);
    const call = rerankCall(reranker, reranked.tokens, options.now() - started, 'ok');
    return { scores: reranked.scores, call };
  } catch (error) {
    log('warn', 'rerank_skipped', {
      traceId: options.traceId,
      ...(isChatModelError(error)
        ? { code: error.code, status: error.status, providerCode: error.providerCode }
        : { error: serializeError(error) }),
    });
    const call = rerankCall(reranker, 0, options.now() - started, outcomeOf(error));
    return { scores: undefined, call };
  }
}

function rerankCall(
  reranker: Reranker,
  tokens: number,
  latencyMs: number,
  outcome: SideCall['outcome'],
): SideCall {
  return {
    purpose: 'rerank',
    provider: reranker.provider,
    model: reranker.id,
    inputTokens: tokens,
    outputTokens: 0,
    latencyMs,
    outcome,
  };
}

function outcomeOf(error: unknown): SideCall['outcome'] {
  if (isChatModelError(error) && error.code === 'rate_limited') return 'rate_limited';
  if (isChatModelError(error) && error.code === 'timeout') return 'timeout';
  return 'error';
}

/** Passages fetched for the answer: as many as the reranker reads. */
export const SEARCH_COUNT = DOCUMENT_RETRIEVAL.candidates;
