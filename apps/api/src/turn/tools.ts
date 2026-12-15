import {
  chooseTools,
  MEMORY_POLICY,
  normalizeUntrustedLine,
  toolCatalog,
  ToolError,
  toolSet,
  type CsvSource,
  type DocumentLibrary,
  type DocumentRef,
  type EmbeddingModel,
  type KnowledgeBaseRef,
  type KnowledgeBaseStore,
  type MemoryStore,
  type PassageNumbers,
  type RankedPassage,
  type Reranker,
  type ToolSet,
  type WebPort,
  type WebSources,
  webSources,
} from '@nexus/core';
import { DOCUMENT_LIMITS, KNOWLEDGE_BASE_LIMIT, type DocumentScope } from '@nexus/shared';
import Papa from 'papaparse';
import type { Db } from '../db/client';
import { dbFailure } from '../db/errors';
import type { DocumentFiles, SideCall, SystemRepo } from '../db/system-repo';
import type { TurnRepo } from '../db/turn-repo';
import { KNOWLEDGE_BASE_LIMIT_REACHED } from '../routes/knowledge-bases';
import { findPassages, judgePassages, SEARCH_COUNT } from './documents';
import { DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS, embedQuery } from './memory';

/*
 * The tools of a turn (Phase 7): the ones it offers, and where they read and write. Everything
 * the tools read runs with the user's own token, so Row Level Security keeps them to their own
 * documents and knowledge bases; only saving a memory goes through the server, as remembering
 * always has.
 */

/** Where a turn's tools read and write (tests fake them). */
export interface ToolStores {
  readonly documents: DocumentLibrary;
  readonly csv: CsvSource;
  readonly memories: MemoryStore;
  readonly knowledgeBases: KnowledgeBaseStore;
  /** The model calls the tools made (embeddings, reranking), for model_usage. */
  readonly sideCalls: readonly SideCall[];
}

/** What a turn knows when it chooses its tools. */
export interface TurnToolsInput {
  /** The user's message. */
  readonly message: string;
  /** The assistant's previous answer, if any. */
  readonly lastAnswer?: string | undefined;
  /** The user's time zone, for dates and times given without one. */
  readonly timeZone?: string | null | undefined;
  /** Docs is on. */
  readonly documents: boolean;
  /** Memory is on, and new memories can be embedded. */
  readonly memory: boolean;
  /** Where the tools that read or write the user's data go: without them, only the others. */
  readonly stores?: ToolStores | undefined;
  /** The run's numbered passages. */
  readonly numbers: PassageNumbers;
  /** A run carried on: the tools it was offered, which it keeps. */
  readonly names?: readonly string[] | undefined;
  /** With Web on: where the web tools search and read, and the run's web pages. */
  readonly web?: { readonly port: WebPort; readonly sources: WebSources } | undefined;
}

/** Tools that read nothing of the user's but the turn: they need no stores. */
const SELF_CONTAINED: ReadonlySet<string> = new Set(['calculator', 'date_time', 'explain_code']);

/** Tools that read the web, and nothing of the user's: they need the web, and Web on. */
const WEB_TOOLS: ReadonlySet<string> = new Set(['search_web', 'read_web_page']);

/** Stores for a turn without any: never called, as their tools aren't offered. */
const NO_STORES: ToolStores = {
  documents: { list: unavailable, search: unavailable, read: unavailable },
  csv: { list: unavailable, read: unavailable },
  memories: { save: unavailable },
  knowledgeBases: { documents: unavailable, knowledgeBases: unavailable, add: unavailable },
  sideCalls: [],
};

function unavailable(): Promise<never> {
  return Promise.reject(new Error('This tool has nowhere to read or write here'));
}

/** The web for a turn without Web on: never called, as the web tools aren't offered. */
const NO_WEB: WebPort = { search: unavailable, read: unavailable };

/**
 * The tools a turn offers (`chooseTools`): none for most messages, which are answered directly.
 * The document tools come with Docs on, the web tools with Web on, and saving a memory only with
 * memory on. A run carried on keeps the tools it was offered.
 */
export function turnTools(input: TurnToolsInput): ToolSet {
  const { stores, web } = input;
  const chosen = input.names
    ? new Set(input.names)
    : chooseTools({
        message: input.message,
        lastAnswer: input.lastAnswer,
        documents: input.documents,
        memory: input.memory,
        web: web !== undefined,
      });
  const catalog = toolCatalog({
    message: input.message,
    lastAnswer: input.lastAnswer,
    timeZone: input.timeZone,
    ...(stores ?? NO_STORES),
    numbers: input.numbers,
    web: web?.port ?? NO_WEB,
    webSources: web?.sources ?? webSources({ numbers: input.numbers }),
  });
  const usable = (name: string) =>
    WEB_TOOLS.has(name) ? web !== undefined : stores !== undefined || SELF_CONTAINED.has(name);
  return toolSet(catalog.filter((tool) => chosen.has(tool.name) && usable(tool.name)));
}

/**
 * Whether the tools read the user's documents or knowledge bases: the run's prompts then hold
 * private context (ADR-016), whatever its first prompt held. Saving a memory reads nothing, and
 * the web tools read only public pages.
 */
export function readsUserData(tools: ToolSet): boolean {
  return tools.tools.some(
    (tool) =>
      !SELF_CONTAINED.has(tool.name) && !WEB_TOOLS.has(tool.name) && tool.name !== 'save_memory',
  );
}

/** Whether the tools reach the web: the turn's model is then one suited to research. */
export function readsWeb(tools: ToolSet): boolean {
  return tools.tools.some((tool) => WEB_TOOLS.has(tool.name));
}

// ── The stores ──────────────────────────────────────────────────────────────────────────────

export interface ToolStoreOptions {
  /** The user's own database client: Row Level Security applies. */
  readonly db: Db;
  readonly turns: Pick<TurnRepo, 'searchDocuments'>;
  readonly files: Pick<DocumentFiles, 'readStart'>;
  readonly system: Pick<SystemRepo, 'saveMemories'>;
  readonly embedder?: EmbeddingModel | undefined;
  readonly reranker?: Reranker | undefined;
  /** With Docs on: the documents the turn answers from. Every ready one without. */
  readonly scope?: DocumentScope | undefined;
  readonly userId: string;
  /** Where a memory saved in this turn comes from: its conversation, and the user's message. */
  readonly source: { readonly conversationId: string; readonly messageId: string };
  readonly traceId: string;
  readonly now: () => number;
}

/** Documents listed at most, newest first. */
const MAX_LISTED = 500;
/** The most of a CSV file read for a query: its rows beyond are left out, and the answer says so. */
export const CSV_READ_BYTES = 2 * 1024 * 1024;
/** A memory the user asked for is meant: as the save_memory tool screens it. */
const ASKED_FOR = { importance: 0.8, confidence: 1 } as const;
const ALL: DocumentScope = { scope: 'all' };

interface Listed {
  readonly ref: DocumentRef;
  readonly language: string | null;
  readonly storagePath: string | null;
}

/** Remembers a promise's value for the request, but not a failure. */
function cached<T>(load: (signal: AbortSignal) => Promise<T>) {
  let value: Promise<T> | undefined;
  return {
    get(signal: AbortSignal): Promise<T> {
      value ??= load(signal).catch((error: unknown) => {
        value = undefined;
        throw error;
      });
      return value;
    },
    clear(): void {
      value = undefined;
    },
  };
}

/** The stores of one request of a turn: lists are read once, as several tools use them. */
export function toolStores(options: ToolStoreOptions): ToolStores {
  const { db, embedder } = options;
  const scope = options.scope ?? ALL;
  const sideCalls: SideCall[] = [];

  const inScope = cached((signal) => listDocuments(db, scope, signal));
  const everyDocument = cached((signal) => listDocuments(db, ALL, signal));
  const knowledgeBases = cached((signal) => listKnowledgeBases(db, signal));

  const documents: DocumentLibrary = {
    list: async (signal) => (await inScope.get(signal)).map((listed) => listed.ref),
    async search(query, documentIds, signal) {
      const embedded =
        embedder &&
        (await embedQuery(embedder, query, options.traceId, {
          timeoutMs: DOCUMENT_QUERY_EMBEDDING_TIMEOUT_MS,
          now: options.now,
        }));
      if (embedded) sideCalls.push(embedded.call);
      if (signal.aborted) throw new ToolError('The search was stopped.');
      const searched: DocumentScope =
        documentIds === undefined
          ? scope
          : { scope: 'chosen', documentIds: [...documentIds], knowledgeBaseIds: [] };
      const found = await findPassages(
        options.turns,
        { text: query, query: embedded, scope: searched, count: SEARCH_COUNT },
        options.traceId,
      );
      const judged = await judgePassages(options.reranker, query, found, {
        traceId: options.traceId,
        embedded: embedded !== undefined,
        now: options.now,
      });
      if (judged.call) sideCalls.push(judged.call);
      return {
        outcome: judged.outcome,
        passages: judged.passages,
        ...(judged.wordsOnly === true && { wordsOnly: true }),
      };
    },
    async read(document, max, signal) {
      const listed = (await inScope.get(signal)).find((one) => one.ref.id === document.id);
      const { data, error, status, count } = await db
        .from('document_chunks')
        .select('id, ordinal, content, heading_path, page_start, page_end, flagged', {
          count: 'exact',
        })
        .eq('document_id', document.id)
        .order('ordinal')
        .limit(max)
        .abortSignal(signal);
      if (error) throw dbFailure(error, status);
      const passages = data.map((row): RankedPassage => ({
        chunkId: row.id,
        documentId: document.id,
        documentTitle: document.title,
        mimeType: document.mimeType,
        language: listed?.language ?? null,
        ordinal: row.ordinal,
        content: row.content,
        headingPath: row.heading_path,
        pageStart: row.page_start,
        pageEnd: row.page_end,
        flagged: row.flagged,
        similarity: null,
        rerankScore: null,
      }));
      return { passages, total: count ?? passages.length };
    },
  };

  const csv: CsvSource = {
    list: async (signal) =>
      (await inScope.get(signal))
        .filter((listed) => listed.ref.mimeType === 'text/csv')
        .map((listed) => listed.ref),
    async read(document, signal) {
      const listed = (await inScope.get(signal)).find((one) => one.ref.id === document.id);
      const bytes =
        listed?.storagePath === undefined || listed.storagePath === null
          ? null
          : await options.files.readStart(listed.storagePath, CSV_READ_BYTES + 1);
      if (bytes === null) {
        throw new ToolError(
          "This CSV file's original isn't kept, so its rows can't be read. The user can add " +
            'the file again.',
        );
      }
      return csvRows(bytes);
    },
  };

  const memories: MemoryStore = {
    async save(memory, signal) {
      if (!embedder) throw new ToolError("Memories can't be saved right now. Try again later.");
      const started = options.now();
      const embedded = await embedder.embed([memory.content], 'document', signal);
      sideCalls.push({
        purpose: 'embed',
        provider: embedder.provider,
        model: embedder.id,
        inputTokens: embedded.tokens,
        outputTokens: 0,
        latencyMs: options.now() - started,
        outcome: 'ok',
      });
      const vector = embedded.vectors[0];
      if (!vector) throw new Error('The memory was not embedded');
      const saved = await options.system.saveMemories(
        options.userId,
        options.source,
        embedder.id,
        [{ action: 'add', kind: memory.kind, content: memory.content, ...ASKED_FOR, vector }],
        MEMORY_POLICY.duplicateSimilarity,
        true,
      );
      if (saved.added > 0) return 'added';
      if (saved.reinforced > 0) return 'reinforced';
      if (saved.refused.includes('limit')) return 'full';
      if (saved.refused.includes('memory_off')) {
        throw new ToolError(
          "Not saved: the user's memory is off. They can turn it on in Settings, then ask again.",
        );
      }
      throw new Error(`save_memories refused the memory: ${saved.refused.join(', ')}`);
    },
  };

  const knowledgeBaseStore: KnowledgeBaseStore = {
    documents: async (signal) => (await everyDocument.get(signal)).map((listed) => listed.ref),
    knowledgeBases: (signal) => knowledgeBases.get(signal),
    async add(target, documentIds, signal) {
      let base: KnowledgeBaseRef;
      if ('create' in target) {
        const { data, error, status } = await db
          .from('knowledge_bases')
          .insert({ name: normalizeUntrustedLine(target.create) })
          .select('id, name')
          .abortSignal(signal)
          .single();
        if (error?.message === 'knowledge_base_limit_reached') {
          throw new ToolError(`Not done: ${KNOWLEDGE_BASE_LIMIT_REACHED}`);
        }
        if (error) throw dbFailure(error, status);
        base = { id: data.id, name: data.name, documentIds: [] };
      } else {
        const found = (await knowledgeBases.get(signal)).find((one) => one.id === target.id);
        if (!found) throw new ToolError('That knowledge base is no longer there.');
        base = found;
      }
      const added = documentIds.filter((id) => !base.documentIds.includes(id));
      if (added.length > 0) {
        const { error, status } = await db
          .from('knowledge_base_documents')
          .upsert(
            added.map((id) => ({ knowledge_base_id: base.id, document_id: id })),
            { onConflict: 'knowledge_base_id,document_id', ignoreDuplicates: true },
          )
          .abortSignal(signal);
        if (error) throw dbFailure(error, status);
      }
      knowledgeBases.clear();
      return { ...base, documentIds: [...base.documentIds, ...added] };
    },
  };

  return { documents, csv, memories, knowledgeBases: knowledgeBaseStore, sideCalls };
}

/** The user's ready documents in `scope`, newest first. */
async function listDocuments(db: Db, scope: DocumentScope, signal: AbortSignal): Promise<Listed[]> {
  let ids: string[] | undefined;
  if (scope.scope === 'chosen') {
    ids = [...scope.documentIds];
    if (scope.knowledgeBaseIds.length > 0) {
      const { data, error, status } = await db
        .from('knowledge_base_documents')
        .select('document_id')
        .in('knowledge_base_id', [...scope.knowledgeBaseIds])
        .abortSignal(signal);
      if (error) throw dbFailure(error, status);
      ids.push(...data.map((row) => row.document_id));
    }
    if (ids.length === 0) return [];
  }
  let query = db
    .from('documents')
    .select('id, title, mime_type, language, storage_path')
    .eq('status', 'ready');
  if (ids) query = query.in('id', [...new Set(ids)]);
  const { data, error, status } = await query
    .order('created_at', { ascending: false })
    .limit(MAX_LISTED)
    .abortSignal(signal);
  if (error) throw dbFailure(error, status);
  return data.map((row) => ({
    ref: { id: row.id, title: row.title, mimeType: row.mime_type },
    language: row.language,
    storagePath: row.storage_path,
  }));
}

async function listKnowledgeBases(db: Db, signal: AbortSignal): Promise<KnowledgeBaseRef[]> {
  const { data, error, status } = await db
    .from('knowledge_bases')
    .select('id, name, knowledge_base_documents(document_id)')
    .order('created_at')
    .limit(KNOWLEDGE_BASE_LIMIT)
    .abortSignal(signal);
  if (error) throw dbFailure(error, status);
  return data.map((row) => ({
    id: row.id,
    name: row.name,
    documentIds: row.knowledge_base_documents.map((member) => member.document_id),
  }));
}

/** What the query tool answers for a file wider than the browser lets anyone add. */
export const CSV_TOO_WIDE =
  `This CSV file has more than ${String(DOCUMENT_LIMITS.maxCsvColumns)} columns, so its rows ` +
  "can't be read. The user can split it into narrower files.";

/**
 * A CSV file's rows, read as the browser reads it when the file is added (papaparse finds the
 * delimiter), from at most `CSV_READ_BYTES` of it: whole rows only, and `maxCsvRows` at most.
 * A file wider than `maxCsvColumns`, which the browser refuses, is refused here too: one sent
 * past the browser would cost seconds of work for each question asked of it.
 */
export function csvRows(bytes: Uint8Array): {
  readonly rows: readonly (readonly string[])[];
  readonly truncated: boolean;
} {
  const cut = bytes.length > CSV_READ_BYTES;
  let text = new TextDecoder().decode(cut ? bytes.subarray(0, CSV_READ_BYTES) : bytes);
  if (cut) text = text.slice(0, text.lastIndexOf('\n') + 1);
  const limit = DOCUMENT_LIMITS.maxCsvRows;
  // One row past the limit shows whether the file has more.
  const { data } = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy', preview: limit + 1 });
  if (data.some((row) => row.length > DOCUMENT_LIMITS.maxCsvColumns)) {
    throw new ToolError(CSV_TOO_WIDE);
  }
  return {
    rows: data.length > limit ? data.slice(0, limit) : data,
    truncated: cut || data.length > limit,
  };
}
