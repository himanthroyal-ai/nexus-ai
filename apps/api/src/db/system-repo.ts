import type { FallbackNotice, MemoryKind } from '@nexus/shared';
import { z } from 'zod';
import type { Tables } from './database.types';
import { dbFailure } from './errors';
import { systemDb } from './system-db';
import { vectorLiteral } from './turn-repo';

export type ProfileRow = Tables<'profiles'>;

export interface OnboardingRecord {
  termsVersion: string;
  displayName?: string | undefined;
  timezone?: string | undefined;
}

/** A model call that failed before the one that wrote (or last tried) the answer. */
export interface FailedCall {
  readonly provider: string;
  /** `provider:model`. */
  readonly model: string;
  readonly outcome: 'error' | 'rate_limited' | 'timeout';
  readonly latencyMs: number;
}

/** How a turn ended: the answer and what it cost (finalize_turn). */
export interface TurnRecord {
  readonly content: string;
  readonly status: 'complete' | 'error' | 'cancelled';
  /** The model that wrote the answer, or the last one tried. Absent when none was called. */
  readonly provider?: string | undefined;
  /** `provider:model`. */
  readonly model?: string | undefined;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly traceId: string;
  /** `fallback`: the answer was written by another model than the first one called. */
  readonly outcome: 'ok' | 'error' | 'rate_limited' | 'timeout' | 'fallback';
  /** The first model called, when another one wrote (or last tried) the answer. */
  readonly fallbackFrom?: string | undefined;
  /** The first fallback the stream showed, kept on the answer so a reload shows it too. */
  readonly fallbackNotice?: FallbackNotice | undefined;
  /** The calls that failed before the last one, oldest first. */
  readonly failedCalls?: readonly FailedCall[] | undefined;
  /** For a failed answer: the error code the user was shown. */
  readonly errorCode?: string | undefined;
  /** The memories the answer used, best first. */
  readonly memoryIds?: readonly string[] | undefined;
}

/** Memory citations are numbered from here, after any [n] source marks (DATABASE_DESIGN §3.2). */
const FIRST_MEMORY_ORDINAL = 101;

/** A memory to save (save_memories): screened by the memory policy, with its embedding. */
export interface MemoryToSave {
  readonly action: 'add' | 'update';
  /** For an update: the memory it replaces. */
  readonly targetId?: string | undefined;
  readonly kind: MemoryKind;
  readonly content: string;
  readonly importance: number;
  readonly confidence: number;
  readonly vector: readonly number[];
}

/** What save_memories did, and why it left any out. */
const SavedMemoriesSchema = z.object({
  added: z.number().int(),
  reinforced: z.number().int(),
  superseded: z.number().int(),
  refused: z.array(z.string()),
});
export type SavedMemories = z.infer<typeof SavedMemoriesSchema>;

/** A model call made around an answer, for a title or a summary (record_usage). */
export interface SideCall {
  readonly purpose: 'title' | 'summary' | 'memory_extract' | 'embed';
  readonly provider: string;
  /** `provider:model`. */
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly outcome: 'ok' | 'error' | 'rate_limited' | 'timeout';
}

/** What the hourly rollup did: daily rows written, and raw rows past 30 days deleted. */
const RollupSchema = z.object({ rows: z.number().int(), purged: z.number().int() });
export type RollupResult = z.infer<typeof RollupSchema>;

export interface SummaryRecord {
  readonly text: string;
  /** The last message the summary covers. */
  readonly throughId: string;
  readonly tokens: number;
}

/**
 * Server-only writes, made with the secret key (SECURITY §3.4). Every function takes the
 * owner's id from the verified token, never from a request body. Keep this surface small:
 * each function is a reviewed exception to Row Level Security.
 */
export interface SystemRepo {
  /** Records 18+ confirmation and terms acceptance after the Turnstile check passed. */
  completeOnboarding(ownerId: string, record: OnboardingRecord): Promise<ProfileRow>;
  /**
   * Saves an answer, its usage and the daily counters, once. `already_closed` means the answer
   * was closed before (stopped through the Data API, or by a newer turn).
   */
  finalizeTurn(
    ownerId: string,
    assistantId: string,
    record: TurnRecord,
  ): Promise<'saved' | 'already_closed'>;
  /** Stores a conversation's rolling summary, which users cannot write themselves. */
  saveSummary(ownerId: string, conversationId: string, summary: SummaryRecord): Promise<void>;
  /** Records the calls for a title or a summary, and adds their tokens to the daily usage. */
  recordUsage(ownerId: string, traceId: string, calls: readonly SideCall[]): Promise<void>;
  /**
   * Saves what a turn found worth remembering (at most 3), from the turn's question, with
   * `model`'s embeddings. Nothing is saved while the owner's memory is off.
   */
  saveMemories(
    ownerId: string,
    source: { readonly conversationId: string; readonly messageId: string },
    model: string,
    memories: readonly MemoryToSave[],
    duplicateSimilarity: number,
  ): Promise<SavedMemories>;
  /**
   * Forgets one of the owner's memories, or all of them without `memoryId`, and records it in
   * the audit log. Returns how many were forgotten: 0 when the memory isn't theirs or is gone.
   */
  forgetMemories(ownerId: string, memoryId?: string): Promise<number>;
  /** Rolls model_usage up into daily totals, and deletes raw rows past 30 days (hourly). */
  rollupUsage(): Promise<RollupResult>;
  /** Deletes expired memories and replaced versions past their time (hourly); returns how many. */
  purgeExpiredMemories(): Promise<number>;
}

export function systemRepo(env: Cloudflare.Env): SystemRepo {
  const db = systemDb(env);
  return {
    async completeOnboarding(ownerId, record) {
      const { data, error, status } = await db
        .rpc('complete_onboarding', {
          p_owner_id: ownerId,
          p_terms_version: record.termsVersion,
          p_display_name: record.displayName,
          p_timezone: record.timezone,
        })
        .single();
      if (error) throw dbFailure(error, status, { notFound: 'Your account was not found.' });
      return data;
    },

    async finalizeTurn(ownerId, assistantId, record) {
      const { error, status } = await db.rpc('finalize_turn', {
        p_owner_id: ownerId,
        p_assistant_id: assistantId,
        p_content: record.content,
        p_status: record.status,
        p_citations: (record.memoryIds ?? []).map((id, index) => ({
          source_type: 'memory',
          memory_id: id,
          ordinal: FIRST_MEMORY_ORDINAL + index,
        })),
        p_usage: {
          ...(record.provider !== undefined &&
            record.model !== undefined && { provider: record.provider, model: record.model }),
          input_tokens: record.inputTokens,
          output_tokens: record.outputTokens,
          latency_ms: Math.round(record.latencyMs),
          trace_id: record.traceId,
          outcome: record.outcome,
          ...(record.fallbackFrom !== undefined && { fallback_from: record.fallbackFrom }),
          ...(record.fallbackNotice !== undefined && {
            fallback_notice: {
              from: record.fallbackNotice.from,
              reason: record.fallbackNotice.reason,
            },
          }),
          ...(record.failedCalls !== undefined &&
            record.failedCalls.length > 0 && {
              attempts: record.failedCalls.map((call) => ({
                provider: call.provider,
                model: call.model,
                outcome: call.outcome,
                latency_ms: Math.round(call.latencyMs),
              })),
            }),
          ...(record.errorCode === undefined ? {} : { error_code: record.errorCode }),
        },
      });
      if (error?.message === 'assistant_message_not_open') return 'already_closed';
      if (error) throw dbFailure(error, status);
      return 'saved';
    },

    async saveMemories(ownerId, source, model, memories, duplicateSimilarity) {
      const { data, error, status } = await db.rpc('save_memories', {
        p_owner_id: ownerId,
        p_conversation_id: source.conversationId,
        p_message_id: source.messageId,
        p_model: model,
        p_memories: memories.map((memory) => ({
          action: memory.action,
          ...(memory.targetId !== undefined && { target_id: memory.targetId }),
          kind: memory.kind,
          content: memory.content,
          importance: memory.importance,
          confidence: memory.confidence,
          embedding: vectorLiteral(memory.vector),
        })),
        p_duplicate_similarity: duplicateSimilarity,
      });
      if (error) throw dbFailure(error, status);
      return SavedMemoriesSchema.parse(data);
    },

    async saveSummary(ownerId, conversationId, summary) {
      const { error, status } = await db.rpc('save_summary', {
        p_owner_id: ownerId,
        p_conversation_id: conversationId,
        p_summary: summary.text,
        p_through_id: summary.throughId,
        p_token_count: summary.tokens,
      });
      if (error) throw dbFailure(error, status, { notFound: 'Conversation not found.' });
    },

    async recordUsage(ownerId, traceId, calls) {
      if (calls.length === 0) return;
      const { error, status } = await db.rpc('record_usage', {
        p_owner_id: ownerId,
        p_trace_id: traceId,
        p_calls: calls.map((call) => ({
          provider: call.provider,
          model: call.model,
          purpose: call.purpose,
          input_tokens: call.inputTokens,
          output_tokens: call.outputTokens,
          latency_ms: Math.round(call.latencyMs),
          outcome: call.outcome,
        })),
      });
      if (error) throw dbFailure(error, status);
    },

    async forgetMemories(ownerId, memoryId) {
      const { data, error, status } = await db.rpc('forget_memories', {
        p_owner_id: ownerId,
        ...(memoryId !== undefined && { p_memory_id: memoryId }),
      });
      if (error) throw dbFailure(error, status);
      return z.number().int().nonnegative().parse(data);
    },

    async rollupUsage() {
      const { data, error, status } = await db.rpc('rollup_usage');
      if (error) throw dbFailure(error, status);
      return RollupSchema.parse(data);
    },

    async purgeExpiredMemories() {
      const { data, error, status } = await db.rpc('purge_expired_memories');
      if (error) throw dbFailure(error, status);
      return z.number().int().nonnegative().parse(data);
    },
  };
}
