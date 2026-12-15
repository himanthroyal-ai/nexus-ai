import { AppError, isAppError, type AgentStep, type FoundPassage } from '@nexus/core';
import {
  DOCUMENT_LIMITS,
  IMAGE_LIMITS,
  SPEECH_LIMITS,
  type Check,
  type FallbackNotice,
  type MemoryKind,
} from '@nexus/shared';
import type { PostgrestError } from '@supabase/postgrest-js';
import { z } from 'zod';
import type { Database, Json, Tables } from './database.types';
import { dbFailure } from './errors';
import { systemAuth, systemDb, systemStorage } from './system-db';
import {
  NumberedPassageSchema,
  TurnContextSchema,
  vectorLiteral,
  type TurnContext,
} from './turn-repo';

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
  /** The passages the answer cites, by their [n]: checked by the server. */
  readonly citations?: readonly CitationToSave[] | undefined;
  /** What the server checked about the answer, for the trust strip. */
  readonly checks?: readonly Check[] | undefined;
  /**
   * The prompt that wrote the answer held the user's memories or document passages: the
   * conversation is private context from now on (ADR-016).
   */
  readonly privateContext?: boolean | undefined;
}

/** A passage an answer cites (message_citations). */
export interface CitationToSave {
  /** Its [n] in the answer. */
  readonly n: number;
  /** A passage of the user's documents: its id. */
  readonly chunkId?: string | undefined;
  /** A web page: its address. */
  readonly url?: string | undefined;
  /** Its document's title, or the page's. */
  readonly title: string;
  /** The words of the passage that back the answer. */
  readonly quote: string;
  /** Null: not checked, as the source is in another language than the answer. */
  readonly verified: boolean | null;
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
  readonly purpose: 'title' | 'summary' | 'memory_extract' | 'embed' | 'rerank';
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

/** A document as the document functions return it (`to_jsonb` of its row). */
const DocumentRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  filename: z.string(),
  mime_type: z.string(),
  size_bytes: z.number(),
  storage_path: z.string().nullable(),
  status: z.string(),
  error: z.string().nullable(),
  page_count: z.number().nullable(),
  chunk_count: z.number(),
  token_count: z.number(),
  language: z.string().nullable(),
  flagged_chunks: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type DocumentRecord = z.infer<typeof DocumentRecordSchema>;

/**
 * create_document's arguments. The generated types make every argument of a function required
 * and not null; the page count and the language may be null.
 */
type CreateDocumentArgs = Database['public']['Functions']['create_document']['Args'];
type CreateDocumentCall = Omit<CreateDocumentArgs, 'p_page_count' | 'p_language'> & {
  p_page_count: number | null;
  p_language: string | null;
};

/** A file the browser read (create_document). */
export interface DocumentToStart {
  readonly title: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly parser: string;
  readonly pageCount: number | null;
  readonly language: string | null;
  readonly ftsConfig: string;
  readonly chunkCount: number;
  readonly tokenCount: number;
}

const DocumentStartedSchema = z.object({
  document: DocumentRecordSchema,
  outcome: z.enum(['created', 'resumed', 'exists']),
  stored: z.array(z.number().int().nonnegative()),
});
export type DocumentStarted = z.infer<typeof DocumentStartedSchema>;

/** A batch the server may embed: the passages its document still lacks (claim_document_chunks). */
const ClaimSchema = z.object({
  title: z.string(),
  stored: z.number().int().nonnegative(),
  missing: z.array(z.number().int().nonnegative()),
});
export type DocumentClaim = z.infer<typeof ClaimSchema>;

/** A passage to save: cleaned and checked by the server, with its embedding. */
export interface ChunkToSave {
  readonly ordinal: number;
  readonly content: string;
  readonly tokenCount: number;
  readonly pageStart: number | null;
  readonly pageEnd: number | null;
  readonly headingPath: string | null;
  readonly charStart: number;
  readonly charEnd: number;
  /** It reads like instructions to a model (SECURITY §6.4). */
  readonly flagged: boolean;
  readonly vector: readonly number[];
}

/** What the hourly cleanup did: documents deleted, and the files to delete from Storage. */
const CleanupSchema = z.object({
  abandoned: z.number().int().nonnegative(),
  paths: z.array(z.string()),
});
export type DocumentCleanup = z.infer<typeof CleanupSchema>;

/** An image (attachments): its file's path, and its size in pixels once the file has arrived. */
const AttachmentRecordSchema = z.object({
  id: z.string(),
  conversation_id: z.string().nullable(),
  storage_path: z.string(),
  mime_type: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  size_bytes: z.number(),
  status: z.enum(['uploading', 'ready']),
  width: z.number().nullable(),
  height: z.number().nullable(),
  created_at: z.string(),
});
export type AttachmentRecord = z.infer<typeof AttachmentRecordSchema>;

/** What the hourly cleanup of agent runs did: runs left behind it ended, and old ones deleted. */
const AgentCleanupSchema = z.object({
  ended: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
});
export type AgentCleanup = z.infer<typeof AgentCleanupSchema>;

// ── Agent runs ──────────────────────────────────────────────────────────────────────────────

const RunStatusSchema = z.enum([
  'running',
  'awaiting_approval',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
]);
/** Where a run stands: working, waiting for the user or the next request, or ended. */
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** A run that ended stays as it ended. */
export function runEnded(status: RunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

/** What the first checkpoint gives: the run it starts, for an answer still being written. */
export interface RunStart {
  readonly conversationId: string;
  /** The answer the run writes. */
  readonly messageId: string;
  /** The task, as the user put it: their message. */
  readonly goal: string;
  readonly traceId: string;
  readonly maxIterations: number;
  /** The memories its prompt holds, best first: its later requests hold the same ones. */
  readonly memoryIds: readonly string[];
}

/** A run's progress, saved in one round trip (agent_checkpoint). */
export interface RunCheckpoint {
  readonly status: RunStatus;
  /** For the first checkpoint only. */
  readonly start?: RunStart | undefined;
  readonly plan?: readonly string[] | null | undefined;
  readonly iterations?: number | undefined;
  readonly toolCalls?: number | undefined;
  /** The chunk ids of the passages it numbered, in order: passage n's is the nth. */
  readonly passageIds?: readonly string[] | undefined;
  /** What the run carries on from, while it is unfinished. */
  readonly state?: unknown;
  /** Why it ended as it did: a ceiling reached, its answer stopped, a failure. */
  readonly errorCode?: string | undefined;
  /** The steps to add, or to change while unfinished. */
  readonly steps: readonly AgentStep[];
  /** The answer so far, kept with its message while the run waits. */
  readonly answer?: string | undefined;
}

/** A run carried on, with what its next request needs (resume_agent_run). */
export interface ResumedRun {
  readonly run: {
    readonly id: string;
    /** The answer it writes. */
    readonly messageId: string;
    readonly goal: string;
    /** What it carries on from, as last saved: checked by the turn. */
    readonly state: unknown;
    readonly passageIds: readonly string[];
    readonly memoryIds: readonly string[];
    readonly traceId: string | null;
  };
  /** The step the user decided on, when the run waited for a decision. */
  readonly decided: { readonly step: number; readonly status: string } | null;
  /** The passages its answer may cite that still exist, by their numbers. */
  readonly passages: readonly { readonly n: number; readonly passage: FoundPassage }[];
  /** What begin_turn returned for its answer, with the memories its prompt held. */
  readonly context: TurnContext;
}

const ResumedRunSchema = z
  .object({
    run: z.object({
      id: z.string(),
      message_id: z.string(),
      goal: z.string(),
      state: z.unknown(),
      passage_ids: z.array(z.string()),
      memory_ids: z.array(z.string()),
      trace_id: z.string().nullable(),
    }),
    decided: z.object({ step: z.number().int(), status: z.string() }).nullable(),
    passages: z.array(NumberedPassageSchema),
    context: TurnContextSchema,
  })
  .transform((row): ResumedRun => ({
    run: {
      id: row.run.id,
      messageId: row.run.message_id,
      goal: row.run.goal,
      state: row.run.state,
      passageIds: row.run.passage_ids,
      memoryIds: row.run.memory_ids,
      traceId: row.run.trace_id,
    },
    decided: row.decided,
    passages: row.passages,
    context: row.context,
  }));

export const RUN_NOT_FOUND = 'That task isn’t here any more. It may have ended.';

/** resume_agent_run raises named exceptions; each becomes a message the user can act on. */
const RUN_ERRORS: Readonly<Record<string, () => AppError>> = {
  run_not_found: () => new AppError('not_found', RUN_NOT_FOUND),
  decision_required: () =>
    new AppError('bad_request', 'This task is waiting for your decision: approve or deny it.'),
  nothing_to_decide: () => new AppError('conflict', 'This task isn’t waiting for a decision.'),
  run_not_resumable: () =>
    new AppError('conflict', 'This task has moved on already: it has ended, or it is carrying on.'),
};

/** The most steps one call to agent_checkpoint takes. */
const STEPS_PER_CHECKPOINT = 50;
/** The most a run's goal keeps of the message, in characters. */
const MAX_GOAL_CHARS = 4_000;

/**
 * A value as JSON the database takes: Postgres refuses a string with half of a surrogate pair,
 * which cutting text by UTF-16 units can leave, so each becomes U+FFFD.
 */
function wellFormed(value: unknown): Json {
  if (typeof value === 'string') return value.replace(/\p{Cs}/gu, '\uFFFD');
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value))
    return value.map((item) => (item === undefined ? null : wellFormed(item)));
  if (typeof value === 'object') {
    const object: Record<string, Json> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined && typeof item !== 'function') object[key] = wellFormed(item);
    }
    return object;
  }
  return null;
}

/** A step as agent_checkpoint takes it. */
function stepRow(step: AgentStep): Json {
  return wellFormed({
    step: step.step,
    kind: step.kind,
    tool: step.tool,
    call_id: step.callId,
    input: step.input ?? {},
    output: step.output,
    summary: step.summary,
    action: step.action,
    status: step.status,
    error_code: step.errorCode,
    error: step.error,
    latency_ms: step.latencyMs === undefined ? undefined : Math.round(step.latencyMs),
  });
}

/** Only an unreachable database is anyone's doing but ours: anything else is a bug to log. */
function checkpointFailure(error: PostgrestError, status: number): Error {
  const failure = dbFailure(error, status);
  if (isAppError(failure) && failure.code === 'provider_unavailable') return failure;
  return new Error(`agent_checkpoint failed: ${error.code} (${String(status)}): ${error.message}`);
}

export const DOCUMENT_NOT_FOUND = 'That document isn’t here. It may have been deleted.';
export const DOCUMENT_NOT_OPEN = 'This document isn’t being added any more. Add the file again.';

const count = (value: number) => value.toLocaleString('en-US');

/** The document functions raise named exceptions; each becomes a message the user can act on. */
const DOCUMENT_ERRORS: Readonly<Record<string, () => AppError>> = {
  onboarding_required: () =>
    new AppError('forbidden', 'Finish setting up your account before you add documents.'),
  document_limit_reached: () =>
    new AppError(
      'conflict',
      `You can keep up to ${count(DOCUMENT_LIMITS.maxDocuments)} documents. Delete one to add ` +
        'another.',
    ),
  chunk_limit_reached: () =>
    new AppError(
      'conflict',
      `Your documents can hold up to ${count(DOCUMENT_LIMITS.maxChunks)} passages, and this ` +
        'one would go past that. Delete a document to make room.',
    ),
  storage_limit_reached: () =>
    new AppError(
      'conflict',
      `Your files can take up to ${count(DOCUMENT_LIMITS.maxStorageBytes / 1024 / 1024)} MB, ` +
        'and this one would go past that. Delete a document to make room.',
    ),
  daily_chunk_limit_reached: () =>
    new AppError(
      'quota_exhausted',
      `You can index up to ${count(DOCUMENT_LIMITS.maxChunksPerDay)} passages a day, and this ` +
        'document would go past that. The count resets at midnight UTC.',
      { retryable: false },
    ),
  document_not_found: () => new AppError('not_found', DOCUMENT_NOT_FOUND),
  document_not_open: () => new AppError('conflict', DOCUMENT_NOT_OPEN),
  document_busy: () =>
    new AppError(
      'conflict',
      'Another part of this document is being indexed. Try again in a moment.',
      { retryable: true },
    ),
  document_incomplete: () =>
    new AppError('conflict', 'Some passages haven’t arrived yet. Send them, then finish.'),
  invalid_chunks: () => new AppError('bad_request', 'The passages sent are invalid.'),
  invalid_document: () => new AppError('bad_request', 'The document details are invalid.'),
};

export const ATTACHMENT_NOT_FOUND = 'That picture isn’t here. It may have been deleted.';

/** The image functions raise named exceptions too. */
const ATTACHMENT_ERRORS: Readonly<Record<string, () => AppError>> = {
  onboarding_required: () =>
    new AppError('forbidden', 'Finish setting up your account before you attach pictures.'),
  invalid_image: () => new AppError('bad_request', 'The picture’s details are invalid.'),
  image_daily_limit_reached: () =>
    new AppError(
      'quota_exhausted',
      `You can attach up to ${count(IMAGE_LIMITS.maxPerDay)} pictures a day. The count resets ` +
        'at midnight UTC.',
      { retryable: false },
    ),
  image_unsent_limit_reached: () =>
    new AppError(
      'conflict',
      `Up to ${count(IMAGE_LIMITS.maxUnsent)} pictures can wait to be sent. Send or remove ` +
        'some first.',
    ),
  image_storage_limit_reached: () =>
    new AppError(
      'conflict',
      `Your pictures can take up to ${count(IMAGE_LIMITS.maxStorageBytes / 1024 / 1024)} MB. ` +
        'Delete conversations with pictures to make room.',
    ),
  attachment_not_found: () => new AppError('not_found', ATTACHMENT_NOT_FOUND),
  attachment_sent: () =>
    new AppError('conflict', 'This picture was sent, so it stays with its conversation.'),
};

/** The speech functions' named exceptions. */
const SPEECH_ERRORS: Readonly<Record<string, () => AppError>> = {
  onboarding_required: () =>
    new AppError('forbidden', 'Finish setting up your account before you use the microphone.'),
  invalid_speech: () => new AppError('bad_request', 'The recording’s length is invalid.'),
  speech_daily_limit_reached: () =>
    new AppError(
      'quota_exhausted',
      `You can turn up to ${count(SPEECH_LIMITS.secondsPerDay / 60)} minutes of speech into ` +
        'text a day. It resets at midnight UTC; you can still type.',
      { retryable: false },
    ),
};

/** A claim of speech seconds: what is left today, and the UTC day it counted against. */
export interface SpeechClaim {
  readonly secondsLeft: number;
  /** YYYY-MM-DD, for releaseSpeech. */
  readonly day: string;
}

const SpeechClaimSchema = z
  .object({ seconds_left: z.number().int(), day: z.string() })
  .transform(({ seconds_left: secondsLeft, day }) => ({ secondsLeft, day }));

function attachmentFailure(error: PostgrestError, status: number): Error {
  return (
    ATTACHMENT_ERRORS[error.message]?.() ??
    dbFailure(error, status, { notFound: ATTACHMENT_NOT_FOUND })
  );
}

function documentFailure(error: PostgrestError, status: number): Error {
  return (
    DOCUMENT_ERRORS[error.message]?.() ?? dbFailure(error, status, { notFound: DOCUMENT_NOT_FOUND })
  );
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
   * `model`'s embeddings. Nothing is saved while the owner's memory is off, nor while automatic
   * remembering is, unless `asked`: the user asked for these and approved their words.
   */
  saveMemories(
    ownerId: string,
    source: { readonly conversationId: string; readonly messageId: string },
    model: string,
    memories: readonly MemoryToSave[],
    duplicateSimilarity: number,
    asked?: boolean,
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
  /**
   * Starts a document the browser read, within the owner's limits, or finds the one already
   * started from the same file.
   */
  createDocument(ownerId: string, document: DocumentToStart): Promise<DocumentStarted>;
  /**
   * Before a batch is embedded: which of its passages the document still lacks, and a claim on
   * the document for 30 seconds, so no passage is embedded twice. Nothing is claimed when none
   * is missing.
   */
  claimDocumentChunks(
    ownerId: string,
    documentId: string,
    ordinals: readonly number[],
  ): Promise<DocumentClaim>;
  /** Ends a claim whose batch wasn't saved, so the next batch needn't wait for it to run out. */
  releaseDocumentChunks(ownerId: string, documentId: string): Promise<void>;
  /**
   * Saves a claimed batch of passages, ending the claim; returns how many the document has.
   * `model_changed`: the document's earlier passages have another embedding model's vectors.
   */
  insertDocumentChunks(
    ownerId: string,
    documentId: string,
    model: string,
    chunks: readonly ChunkToSave[],
  ): Promise<number | 'model_changed'>;
  /** Marks the document ready once every passage is in. */
  finishDocument(ownerId: string, documentId: string): Promise<DocumentRecord>;
  /** Marks the document failed, with a short code, and drops its passages. */
  failDocument(ownerId: string, documentId: string, code: string): Promise<DocumentRecord>;
  /** Deletes the document and records it in the audit log; returns its file's path, if any. */
  deleteDocument(ownerId: string, documentId: string): Promise<string | null>;
  /** Deletes abandoned uploads; returns them and the files no document owns (hourly). */
  cleanupDocuments(limit?: number): Promise<DocumentCleanup>;
  /**
   * Starts an image upload, within the owner's limits, with the type and size the browser
   * declared; its file goes to the returned path.
   */
  createAttachment(ownerId: string, mimeType: string, sizeBytes: number): Promise<AttachmentRecord>;
  /** Marks an image ready, with what the server read from its file. Ready ones stay as they are. */
  finishAttachment(
    ownerId: string,
    attachmentId: string,
    file: { readonly sizeBytes: number; readonly width: number; readonly height: number },
  ): Promise<AttachmentRecord>;
  /** Deletes an image not yet sent; returns its file's path. */
  deleteAttachment(ownerId: string, attachmentId: string): Promise<string>;
  /** Deletes images never sent; returns them and the files no image owns (hourly). */
  cleanupAttachments(limit?: number): Promise<DocumentCleanup>;
  /**
   * Ends agent runs left behind (by a request that died, or a user who never came back),
   * closing their answers, and deletes runs that ended over 30 days ago (hourly).
   */
  cleanupAgentRuns(limit?: number): Promise<AgentCleanup>;
  /**
   * Saves a run's progress: its steps (in batches of 50), its counters, its state while it is
   * unfinished, and the answer so far. The first checkpoint starts the run. Returns the run's
   * status: a run that had ended (its answer was stopped, or closed by a newer turn) stays as it
   * was, which tells the turn to stop; a run whose answer closed before it started is
   * `cancelled`.
   */
  agentCheckpoint(ownerId: string, runId: string, checkpoint: RunCheckpoint): Promise<RunStatus>;
  /**
   * Carries on the owner's run in its conversation, with their decision on the call it waits
   * on: `approve` or `deny`, or none for a run that paused. Returns what the next request needs.
   */
  resumeAgentRun(
    ownerId: string,
    conversationId: string,
    runId: string,
    decision?: 'approve' | 'deny',
  ): Promise<ResumedRun>;
  /**
   * Counts a web search against the owner's share for today as it starts (claim_web_search):
   * the searches left after it, or `limit` when none was left, and then nothing is counted.
   * `capacityLeft`: how the month's search allowance is holding up (core searchCapacityLeft);
   * null keeps the full share.
   */
  claimWebSearch(ownerId: string, capacityLeft: number | null): Promise<number | 'limit'>;
  /**
   * Counts a recording's seconds (at least 10, as Groq counts) against the owner's day, before
   * it is transcribed. Throws when the day's allowance can't hold them.
   */
  claimSpeech(ownerId: string, seconds: number): Promise<SpeechClaim>;
  /** Gives back a claim no provider could transcribe, on the day it was made. */
  releaseSpeech(ownerId: string, claim: SpeechClaim, seconds: number): Promise<void>;
  /**
   * Deletes the account (the Auth user, and with it every row of theirs), records the deletion,
   * and returns the account's files for the caller to delete. An account already gone is
   * deleted again without error, so a retry after a failure finishes the job.
   */
  deleteAccount(ownerId: string): Promise<AccountFiles>;
}

/** An account's files, by bucket, as `account_deleted` finds them. */
export interface AccountFiles {
  readonly documents: readonly string[];
  readonly attachments: readonly string[];
}

const AccountFilesSchema = z.object({
  documents: z.array(z.string()),
  attachments: z.array(z.string()),
});

export const ACCOUNT_NOT_DELETED = 'Your account couldn’t be deleted right now. Try again.';
/** How long deleting an account waits before its one retry. */
const ACCOUNT_RETRY_MS = 250;

export function systemRepo(env: Cloudflare.Env): SystemRepo {
  const db = systemDb(env);
  return {
    async deleteAccount(ownerId) {
      let response: Response;
      try {
        response = await systemAuth(env).deleteUser(ownerId);
        // Once more after a server error: deleting the account can deadlock with an answer
        // being saved at that moment (Phase 10), and the second try then goes through.
        if (response.status >= 500) {
          await response.body?.cancel();
          await new Promise((resolve) => setTimeout(resolve, ACCOUNT_RETRY_MS));
          response = await systemAuth(env).deleteUser(ownerId);
        }
      } catch (error) {
        throw new AppError('provider_unavailable', ACCOUNT_NOT_DELETED, { cause: error });
      }
      // 404: already deleted, by an earlier try that failed after this step.
      if (!response.ok && response.status !== 404) {
        throw new AppError('provider_unavailable', ACCOUNT_NOT_DELETED, {
          cause: new Error(`Auth answered ${String(response.status)}`),
        });
      }
      await response.body?.cancel();
      const { data, error, status } = await db.rpc('account_deleted', { p_user_id: ownerId });
      if (error) throw dbFailure(error, status);
      return AccountFilesSchema.parse(data);
    },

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
        p_citations: [
          ...(record.citations ?? []).map((citation) =>
            citation.url === undefined
              ? {
                  source_type: 'chunk',
                  chunk_id: citation.chunkId,
                  ordinal: citation.n,
                  title: citation.title,
                  quote: citation.quote,
                  verified: citation.verified,
                }
              : {
                  source_type: 'web',
                  url: citation.url,
                  ordinal: citation.n,
                  title: citation.title,
                  quote: citation.quote,
                  verified: citation.verified,
                },
          ),
          ...(record.memoryIds ?? []).map((id, index) => ({
            source_type: 'memory',
            memory_id: id,
            ordinal: FIRST_MEMORY_ORDINAL + index,
          })),
        ],
        ...(record.checks !== undefined && { p_checks: { items: [...record.checks] } }),
        p_private_context: record.privateContext === true,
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

    async saveMemories(ownerId, source, model, memories, duplicateSimilarity, asked) {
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
        ...(asked === true && { p_asked: true }),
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

    async createDocument(ownerId, document) {
      const args: CreateDocumentCall = {
        p_owner_id: ownerId,
        p_title: document.title,
        p_filename: document.filename,
        p_mime_type: document.mimeType,
        p_size_bytes: document.sizeBytes,
        p_sha256: document.sha256,
        p_parser: document.parser,
        p_page_count: document.pageCount,
        p_language: document.language,
        p_fts_config: document.ftsConfig,
        p_chunk_count: document.chunkCount,
        p_token_count: document.tokenCount,
      };
      const { data, error, status } = await db.rpc('create_document', args as CreateDocumentArgs);
      if (error) throw documentFailure(error, status);
      return DocumentStartedSchema.parse(data);
    },

    async claimDocumentChunks(ownerId, documentId, ordinals) {
      const { data, error, status } = await db.rpc('claim_document_chunks', {
        p_owner_id: ownerId,
        p_document_id: documentId,
        p_ordinals: [...ordinals],
      });
      if (error) throw documentFailure(error, status);
      return ClaimSchema.parse(data);
    },

    async releaseDocumentChunks(ownerId, documentId) {
      const { error, status } = await db.rpc('release_document_chunks', {
        p_owner_id: ownerId,
        p_document_id: documentId,
      });
      if (error) throw documentFailure(error, status);
    },

    async insertDocumentChunks(ownerId, documentId, model, chunks) {
      const { data, error, status } = await db.rpc('insert_document_chunks', {
        p_owner_id: ownerId,
        p_document_id: documentId,
        p_model: model,
        p_chunks: chunks.map((chunk) => ({
          ordinal: chunk.ordinal,
          content: chunk.content,
          token_count: chunk.tokenCount,
          page_start: chunk.pageStart,
          page_end: chunk.pageEnd,
          heading_path: chunk.headingPath,
          char_start: chunk.charStart,
          char_end: chunk.charEnd,
          flagged: chunk.flagged,
          embedding: vectorLiteral(chunk.vector),
        })),
      });
      if (error?.message === 'embedding_model_changed') return 'model_changed';
      if (error) throw documentFailure(error, status);
      return z.number().int().nonnegative().parse(data);
    },

    async finishDocument(ownerId, documentId) {
      const { data, error, status } = await db.rpc('finish_document', {
        p_owner_id: ownerId,
        p_document_id: documentId,
      });
      if (error) throw documentFailure(error, status);
      return DocumentRecordSchema.parse(data);
    },

    async failDocument(ownerId, documentId, code) {
      const { data, error, status } = await db.rpc('fail_document', {
        p_owner_id: ownerId,
        p_document_id: documentId,
        p_error: code,
      });
      if (error) throw documentFailure(error, status);
      return DocumentRecordSchema.parse(data);
    },

    async deleteDocument(ownerId, documentId) {
      const { data, error, status } = await db.rpc('delete_document', {
        p_owner_id: ownerId,
        p_document_id: documentId,
      });
      if (error) throw documentFailure(error, status);
      return z.string().nullable().parse(data);
    },

    async cleanupDocuments(limit) {
      const { data, error, status } = await db.rpc(
        'document_cleanup',
        limit === undefined ? {} : { p_limit: limit },
      );
      if (error) throw dbFailure(error, status);
      return CleanupSchema.parse(data);
    },

    async createAttachment(ownerId, mimeType, sizeBytes) {
      const { data, error, status } = await db.rpc('create_attachment', {
        p_owner_id: ownerId,
        p_mime_type: mimeType,
        p_size_bytes: sizeBytes,
      });
      if (error) throw attachmentFailure(error, status);
      return AttachmentRecordSchema.parse(data);
    },

    async finishAttachment(ownerId, attachmentId, file) {
      const { data, error, status } = await db.rpc('finish_attachment', {
        p_owner_id: ownerId,
        p_attachment_id: attachmentId,
        p_size_bytes: file.sizeBytes,
        p_width: file.width,
        p_height: file.height,
      });
      if (error) throw attachmentFailure(error, status);
      return AttachmentRecordSchema.parse(data);
    },

    async deleteAttachment(ownerId, attachmentId) {
      const { data, error, status } = await db.rpc('delete_attachment', {
        p_owner_id: ownerId,
        p_attachment_id: attachmentId,
      });
      if (error) throw attachmentFailure(error, status);
      return z.string().parse(data);
    },

    async cleanupAttachments(limit) {
      const { data, error, status } = await db.rpc(
        'attachment_cleanup',
        limit === undefined ? {} : { p_limit: limit },
      );
      if (error) throw dbFailure(error, status);
      return CleanupSchema.parse(data);
    },

    async cleanupAgentRuns(limit) {
      const { data, error, status } = await db.rpc(
        'agent_cleanup',
        limit === undefined ? {} : { p_limit: limit },
      );
      if (error) throw dbFailure(error, status);
      return AgentCleanupSchema.parse(data);
    },

    async agentCheckpoint(ownerId, runId, checkpoint) {
      const { start, steps } = checkpoint;
      const batches: (readonly AgentStep[])[] = [];
      for (let index = 0; index < steps.length; index += STEPS_PER_CHECKPOINT) {
        batches.push(steps.slice(index, index + STEPS_PER_CHECKPOINT));
      }
      if (batches.length === 0) batches.push([]);
      let saved: RunStatus = 'running';
      for (const [index, batch] of batches.entries()) {
        // Earlier batches only add steps; the last one says where the run stands.
        const last = index === batches.length - 1;
        const run = {
          status: last ? checkpoint.status : 'running',
          ...(index === 0 &&
            start && {
              conversation_id: start.conversationId,
              message_id: start.messageId,
              goal: Array.from(start.goal).slice(0, MAX_GOAL_CHARS).join(''),
              trace_id: start.traceId,
              max_iterations: start.maxIterations,
              memory_ids: start.memoryIds,
            }),
          ...(last && {
            plan: checkpoint.plan,
            iterations: checkpoint.iterations,
            tool_calls: checkpoint.toolCalls,
            passage_ids: checkpoint.passageIds,
            state: checkpoint.state,
            error_code: checkpoint.errorCode,
          }),
        };
        const { data, error, status } = await db.rpc('agent_checkpoint', {
          p_owner_id: ownerId,
          p_run_id: runId,
          p_run: wellFormed(run),
          p_steps: batch.map(stepRow),
          ...(last && checkpoint.answer !== undefined && { p_answer: checkpoint.answer }),
        });
        if (error?.message === 'answer_not_open') return 'cancelled';
        if (error) throw checkpointFailure(error, status);
        saved = RunStatusSchema.parse(data);
        if (runEnded(saved)) return saved;
      }
      return saved;
    },

    async resumeAgentRun(ownerId, conversationId, runId, decision) {
      const { data, error, status } = await db.rpc('resume_agent_run', {
        p_owner_id: ownerId,
        p_conversation_id: conversationId,
        p_run_id: runId,
        ...(decision !== undefined && { p_decision: decision }),
      });
      if (error) {
        throw (
          RUN_ERRORS[error.message]?.() ?? dbFailure(error, status, { notFound: RUN_NOT_FOUND })
        );
      }
      return ResumedRunSchema.parse(data);
    },

    async claimWebSearch(ownerId, capacityLeft) {
      const { data, error, status } = await db.rpc('claim_web_search', {
        p_owner_id: ownerId,
        ...(capacityLeft !== null && { p_capacity_left: capacityLeft }),
      });
      if (error?.message === 'web_search_limit_reached') return 'limit';
      if (error) throw dbFailure(error, status);
      return data;
    },

    async claimSpeech(ownerId, seconds) {
      const { data, error, status } = await db.rpc('claim_speech', {
        p_owner_id: ownerId,
        p_seconds: seconds,
      });
      if (error) throw SPEECH_ERRORS[error.message]?.() ?? dbFailure(error, status);
      return SpeechClaimSchema.parse(data);
    },

    async releaseSpeech(ownerId, claim, seconds) {
      const { error, status } = await db.rpc('release_speech', {
        p_owner_id: ownerId,
        p_day: claim.day,
        p_seconds: seconds,
      });
      if (error) throw dbFailure(error, status);
    },
  };
}

// ── Files (Storage) ─────────────────────────────────────────────────────────────────────────

/** Paths a Storage delete takes at once. */
const REMOVE_BATCH = 1000;

export const STORAGE_UNAVAILABLE = 'File storage isn’t available right now. Try again.';

const SignedUploadSchema = z.object({ url: z.string().startsWith('/') });
const SignedDownloadSchema = z.object({ signedURL: z.string().startsWith('/') });
const ObjectInfoSchema = z.object({
  size: z.number().int().nonnegative(),
  content_type: z.string(),
});
const StorageErrorSchema = z
  .object({ statusCode: z.union([z.string(), z.number()]), code: z.string() })
  .partial();

/** The stored file's size and declared type. */
export interface StoredFile {
  readonly size: number;
  readonly contentType: string;
}

/**
 * Files in one of the private buckets (DATABASE_DESIGN §6), with the secret key: `documents`,
 * or `attachments` for images. Paths come from the database (`documents.storage_path`,
 * `attachments.storage_path`), never from a request.
 */
export interface DocumentFiles {
  /** A link to upload the file once, without overwriting, valid for Storage's 2 hours. */
  signUpload(path: string): Promise<string>;
  /** The stored file's size and type, or null when it isn't there. */
  stat(path: string): Promise<StoredFile | null>;
  /** The file's first bytes, at most `length`, or null when it isn't there. */
  readStart(path: string, length: number): Promise<Uint8Array | null>;
  /**
   * A link to the file for `seconds`, as a download named `filename` when given; null when the
   * file isn't there.
   */
  signDownload(path: string, seconds: number, filename?: string): Promise<string | null>;
  /** Deletes files; missing ones are skipped. */
  remove(paths: readonly string[]): Promise<void>;
}

/** Each path segment encoded, the slashes kept. */
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** Storage answers a missing object with 400 and a NoSuchKey body, or with 404. */
async function failedResponse(response: Response): Promise<'missing' | Error> {
  const body = StorageErrorSchema.safeParse(await response.json().catch(() => null));
  const code = body.success ? body.data.code : undefined;
  if (response.status === 404 || code === 'NoSuchKey') return 'missing';
  const detail = `Storage error ${String(response.status)}${code ? ` (${code})` : ''}`;
  if (response.status >= 500) {
    return new AppError('provider_unavailable', STORAGE_UNAVAILABLE, { cause: new Error(detail) });
  }
  return new Error(detail);
}

async function readJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) {
    const failure = await failedResponse(response);
    throw failure === 'missing' ? new Error('Storage error: object not found') : failure;
  }
  return schema.parse(await response.json());
}

/** At most `length` bytes from the start of a body, without reading the rest. */
async function readUpTo(body: ReadableStream<Uint8Array>, length: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const bytes = new Uint8Array(length);
  let filled = 0;
  try {
    while (filled < length) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, length - filled);
      bytes.set(part, filled);
      filled += part.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return bytes.subarray(0, filled);
}

/** Documents' files, in the `documents` bucket. */
export function documentFiles(env: Cloudflare.Env): DocumentFiles {
  return bucketFiles(env, 'documents');
}

/** Images' files, in the `attachments` bucket. */
export function attachmentFiles(env: Cloudflare.Env): DocumentFiles {
  return bucketFiles(env, 'attachments');
}

function bucketFiles(env: Cloudflare.Env, bucket: 'documents' | 'attachments'): DocumentFiles {
  const storage = systemStorage(env);
  const call = async (path: string, init?: RequestInit): Promise<Response> => {
    try {
      return await storage.fetch(path, init);
    } catch (error) {
      throw new AppError('provider_unavailable', STORAGE_UNAVAILABLE, { cause: error });
    }
  };
  const post = (path: string, body: unknown) =>
    call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  return {
    async signUpload(path) {
      const response = await post(`/object/upload/sign/${bucket}/${encodePath(path)}`, {});
      return `${storage.url}${(await readJson(response, SignedUploadSchema)).url}`;
    },

    async stat(path) {
      const response = await call(`/object/info/${bucket}/${encodePath(path)}`);
      if (!response.ok) {
        const failure = await failedResponse(response);
        if (failure === 'missing') return null;
        throw failure;
      }
      const info = ObjectInfoSchema.parse(await response.json());
      return { size: info.size, contentType: info.content_type };
    },

    async readStart(path, length) {
      const response = await call(`/object/authenticated/${bucket}/${encodePath(path)}`, {
        headers: { range: `bytes=0-${String(length - 1)}` },
      });
      if (!response.ok) {
        const failure = await failedResponse(response);
        if (failure === 'missing') return null;
        throw failure;
      }
      // A server that ignores the range sends the whole file: only the start is read.
      return response.body
        ? readUpTo(response.body as ReadableStream<Uint8Array>, length)
        : new Uint8Array();
    },

    async signDownload(path, seconds, filename) {
      const response = await post(`/object/sign/${bucket}/${encodePath(path)}`, {
        expiresIn: seconds,
      });
      if (!response.ok) {
        const failure = await failedResponse(response);
        if (failure === 'missing') return null;
        throw failure;
      }
      const { signedURL } = SignedDownloadSchema.parse(await response.json());
      const download = filename === undefined ? '' : `&download=${encodeURIComponent(filename)}`;
      return `${storage.url}${signedURL}${download}`;
    },

    async remove(paths) {
      for (let start = 0; start < paths.length; start += REMOVE_BATCH) {
        const response = await call(`/object/${bucket}`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prefixes: paths.slice(start, start + REMOVE_BATCH) }),
        });
        if (!response.ok) {
          const failure = await failedResponse(response);
          if (failure !== 'missing') throw failure;
        }
      }
    },
  };
}
