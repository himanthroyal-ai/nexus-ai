import { z } from 'zod';

/**
 * The file types NEXUS reads (SECURITY §4): the extensions each may have, and the types a
 * browser may declare for it. Browsers take the declared type from the operating system, so it
 * varies: Windows calls a CSV file `application/vnd.ms-excel` when Excel is installed. A file
 * with no declared type, or the generic `application/octet-stream`, is judged by its contents.
 */
export const DOCUMENT_TYPES = {
  'application/pdf': {
    label: 'PDF',
    extensions: ['.pdf'],
    declared: ['application/pdf', 'application/x-pdf'],
  },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    label: 'Word',
    extensions: ['.docx'],
    declared: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  'text/plain': { label: 'Text', extensions: ['.txt'], declared: ['text/plain'] },
  'text/markdown': {
    label: 'Markdown',
    extensions: ['.md', '.markdown'],
    declared: ['text/markdown', 'text/x-markdown', 'text/plain'],
  },
  'text/csv': {
    label: 'CSV',
    extensions: ['.csv'],
    declared: [
      'text/csv',
      'application/csv',
      'text/x-csv',
      'text/comma-separated-values',
      'application/vnd.ms-excel',
      'text/plain',
    ],
  },
} as const;

export type DocumentMimeType = keyof typeof DOCUMENT_TYPES;
export const DOCUMENT_MIME_TYPES = Object.keys(DOCUMENT_TYPES) as [
  DocumentMimeType,
  ...DocumentMimeType[],
];
export const DocumentMimeTypeSchema = z.enum(DOCUMENT_MIME_TYPES);

/**
 * Limits shared by the browser, the API and the database (DATABASE_DESIGN §3.4, §6, §7). The
 * database enforces the counts per person and per batch, the file size and the passage length
 * (migration `20261212160000_document_store.sql`); the Storage bucket, the file size too.
 */
export const DOCUMENT_LIMITS = {
  /** One file, as uploaded. */
  maxFileBytes: 20 * 1024 * 1024,
  /** Documents one person may keep. */
  maxDocuments: 25,
  /** Passages one person may keep, across all their documents. */
  maxChunks: 3000,
  /**
   * Files one person may keep, in all: Storage's free 1 GB is shared by everyone. A failed
   * document's file is deleted, so it doesn't count.
   */
  maxStorageBytes: 50 * 1024 * 1024,
  /**
   * Passages one person may start indexing in a UTC day, adding a document again included: a
   * fair share of the free embedding allowance that everyone shares.
   */
  maxChunksPerDay: 3000,
  /** One passage's text. */
  maxChunkChars: 8000,
  /**
   * Passages sent to be indexed in one request. More save little time, since the model's time
   * follows the tokens, and a batch's Worker CPU grows with its passages (DEVELOPMENT_STATUS,
   * Phase 12 task 5).
   */
  chunkBatchSize: 16,
  /**
   * A batch's size as sent, in bytes of JSON: long passages go fewer to a request, within the
   * API's 256 KB body limit.
   */
  chunkBatchBytes: 200 * 1024,
  /** Passages one request for a document's passages returns, at most. */
  maxPassagesPerRead: 50,
  /** PDF pages read from one file. */
  maxPdfPages: 500,
  /** A Word file's size once unzipped: a guard against zip bombs. */
  maxDocxUnzippedBytes: 100 * 1024 * 1024,
  /** CSV rows read from one file; later rows are left out. */
  maxCsvRows: 200_000,
  /** CSV columns: a file with more is refused. */
  maxCsvColumns: 200,
} as const;

/** Why a file can't be added, with what the app tells the person (SECURITY §4). */
export const DOCUMENT_PROBLEMS = {
  unsupported_type: 'Only PDF, Word (.docx), text, Markdown and CSV files can be added.',
  type_mismatch: "This file's contents don't match its type.",
  empty: 'This file is empty.',
  too_large: 'Files can be up to 20 MB.',
  executable: 'This file is a program, not a document.',
  archive: 'This file is an archive. Add the documents inside it one at a time.',
  macros: "Word files with macros can't be added. Save it as a .docx without macros.",
  protected: 'This file is locked with a password or against copying. Unlock it and add it again.',
  old_word: 'This Word file is locked or in the old .doc format. Save it as an unlocked .docx.',
  too_large_unzipped: 'This Word file is too large once unzipped (over 100 MB).',
  not_text: "This file doesn't contain readable text.",
  too_many_pages: 'PDFs can have up to 500 pages.',
  too_many_columns: 'CSV files can have up to 200 columns.',
  no_text: "No text was found. Scanned pages (pictures of text) can't be read yet.",
  unreadable: "This file couldn't be read. It may be damaged.",
  timed_out: 'Reading this file took too long.',
} as const;

export type DocumentProblem = keyof typeof DOCUMENT_PROBLEMS;

// ── The document API (/api/v1/documents) ────────────────────────────────────────────────────

/**
 * Where a document is in being added (DATABASE_DESIGN §3.4). The browser reads files itself, so
 * `parsing` isn't used yet.
 */
export const DOCUMENT_STATUSES = ['uploaded', 'parsing', 'embedding', 'ready', 'failed'] as const;
export const DocumentStatusSchema = z.enum(DOCUMENT_STATUSES);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;

/**
 * Why indexing stopped, beyond the problems a file can have (`DOCUMENT_PROBLEMS`): a failed
 * document's `error` is one of these codes or a problem's.
 */
export const DOCUMENT_FAILURES = {
  file_mismatch: "The file that arrived isn't the one that was read. Add it again.",
  embedding_model_changed:
    'NEXUS changed how it indexes documents while this one was being added. Add it again.',
} as const;

export type DocumentFailure = keyof typeof DOCUMENT_FAILURES;

/** What the app says about a failed document. */
export function documentFailureMessage(code: string | null): string {
  if (code !== null && Object.hasOwn(DOCUMENT_FAILURES, code)) {
    return DOCUMENT_FAILURES[code as DocumentFailure];
  }
  if (code !== null && Object.hasOwn(DOCUMENT_PROBLEMS, code)) {
    return DOCUMENT_PROBLEMS[code as DocumentProblem];
  }
  return "This document couldn't be added. Add it again.";
}

/** Text a person named: no control characters, which could break a header or a layout. */
const NAME = z.string().refine((value) => !/\p{Cc}/u.test(value), 'Remove control characters.');

/** A document, as the Knowledge page lists it. */
export const DocumentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  filename: z.string(),
  mimeType: DocumentMimeTypeSchema,
  sizeBytes: z.number().int().positive(),
  status: DocumentStatusSchema,
  /** Why it failed: a code that `documentFailureMessage` explains. */
  error: z.string().nullable(),
  pageCount: z.number().int().nonnegative().nullable(),
  chunkCount: z.number().int().nonnegative(),
  tokenCount: z.number().int().nonnegative(),
  /** An ISO 639-1 code, or null when unsure. */
  language: z.string().nullable(),
  /** Passages that read like instructions to a model (SECURITY §6.4). */
  flaggedChunks: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DocumentItem = z.infer<typeof DocumentSchema>;

/** Every document, newest first, with the limits they count against. */
export const DocumentListSchema = z.object({
  documents: z.array(DocumentSchema),
  limits: z.object({
    documents: z.number().int().positive(),
    chunks: z.number().int().positive(),
    storageBytes: z.number().int().positive(),
    chunksPerDay: z.number().int().positive(),
  }),
});
export type DocumentList = z.infer<typeof DocumentListSchema>;

/** POST body: a file the browser has read (`ParsedDocument` in apps/web/lib/documents). */
export const DocumentCreateSchema = z.strictObject({
  title: NAME.pipe(z.string().trim().min(1).max(300)),
  filename: NAME.pipe(z.string().min(1).max(255)),
  mimeType: DocumentMimeTypeSchema,
  sizeBytes: z.number().int().min(1).max(DOCUMENT_LIMITS.maxFileBytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  parser: NAME.pipe(z.string().min(1).max(64)),
  pageCount: z.number().int().min(0).max(DOCUMENT_LIMITS.maxPdfPages).nullable(),
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/)
    .nullable(),
  /** A full-text search configuration from the database's allow-list. */
  ftsConfig: z.string().regex(/^[a-z]{2,20}$/),
  chunkCount: z.number().int().min(1).max(DOCUMENT_LIMITS.maxChunks),
  tokenCount: z.number().int().min(0),
});
export type DocumentCreate = z.infer<typeof DocumentCreateSchema>;

/**
 * What adding a file found: `created`, so the file and every passage are sent; `resumed`, so
 * only the passages not in `stored` (and the file, when `upload` is set); or `exists`: it is
 * ready already.
 */
export const DocumentStartSchema = z.object({
  document: DocumentSchema,
  outcome: z.enum(['created', 'resumed', 'exists']),
  stored: z.array(z.number().int().nonnegative()),
  /**
   * Where to send the file, once, within 2 hours, with `contentType` as its type. Null when
   * the file is there already.
   */
  upload: z.object({ url: z.url(), contentType: DocumentMimeTypeSchema }).nullable(),
});
export type DocumentStart = z.infer<typeof DocumentStartSchema>;

/** One passage to index, as `prepareDocument` cut it (`PreparedChunk` in @nexus/core). */
export const DocumentChunkInputSchema = z
  .strictObject({
    ordinal: z
      .number()
      .int()
      .min(0)
      .max(DOCUMENT_LIMITS.maxChunks - 1),
    content: z.string().min(1).max(DOCUMENT_LIMITS.maxChunkChars),
    tokenCount: z.number().int().min(0),
    pageStart: z.number().int().min(1).nullable(),
    pageEnd: z.number().int().min(1).nullable(),
    headingPath: z.string().max(500).nullable(),
    charStart: z.number().int().min(0),
    charEnd: z.number().int().min(0),
  })
  .refine((chunk) => chunk.charEnd >= chunk.charStart, 'A passage ends after it starts.')
  .refine(
    (chunk) =>
      chunk.pageStart === null
        ? chunk.pageEnd === null
        : chunk.pageEnd !== null && chunk.pageEnd >= chunk.pageStart,
    'A passage has both its pages or neither, the last after the first.',
  );
export type DocumentChunkInput = z.infer<typeof DocumentChunkInputSchema>;

/** POST body: a batch of passages, at most `chunkBatchSize` and `chunkBatchBytes`. */
export const DocumentChunkBatchSchema = z.strictObject({
  chunks: z.array(DocumentChunkInputSchema).min(1).max(DOCUMENT_LIMITS.chunkBatchSize),
});
export type DocumentChunkBatch = z.infer<typeof DocumentChunkBatchSchema>;

/** How many passages the document has after a batch. */
export const DocumentChunksStoredSchema = z.object({ stored: z.number().int().nonnegative() });

/** PATCH body: a new title. */
export const DocumentPatchSchema = z.strictObject({
  title: NAME.pipe(z.string().trim().min(1).max(300)),
});
export type DocumentPatch = z.infer<typeof DocumentPatchSchema>;

/** A link to the document's file, valid for a minute. */
export const DocumentFileSchema = z.object({ url: z.url() });

/** A passage of a document, as the Knowledge page and the document viewer show it. */
export const DocumentPassageSchema = z.object({
  /** Its place in the document, from 0. */
  ordinal: z.number().int().nonnegative(),
  content: z.string(),
  headingPath: z.string().nullable(),
  pageStart: z.number().int().positive().nullable(),
  pageEnd: z.number().int().positive().nullable(),
  tokenCount: z.number().int().nonnegative(),
  /** It reads like instructions to a model (SECURITY §6.4). */
  flagged: z.boolean(),
});
export type DocumentPassage = z.infer<typeof DocumentPassageSchema>;

/** A document's passages in order, from the one asked for, and how many it has in all. */
export const DocumentPassagesSchema = z.object({
  passages: z.array(DocumentPassageSchema),
  total: z.number().int().nonnegative(),
});
export type DocumentPassages = z.infer<typeof DocumentPassagesSchema>;

// ── Knowledge bases (/api/v1/knowledge-bases) ───────────────────────────────────────────────

/** Knowledge bases one person may make. */
export const KNOWLEDGE_BASE_LIMIT = 50;

/** A named group of documents, to search together. */
export const KnowledgeBaseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  documentIds: z.array(z.uuid()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type KnowledgeBase = z.infer<typeof KnowledgeBaseSchema>;

export const KnowledgeBaseListSchema = z.object({
  knowledgeBases: z.array(KnowledgeBaseSchema),
  limit: z.number().int().positive(),
});
export type KnowledgeBaseList = z.infer<typeof KnowledgeBaseListSchema>;

export const KnowledgeBaseCreateSchema = z.strictObject({
  name: NAME.pipe(z.string().trim().min(1).max(120)),
  description: z.string().trim().max(2000).nullable().optional(),
});
export type KnowledgeBaseCreate = z.infer<typeof KnowledgeBaseCreateSchema>;

export const KnowledgeBasePatchSchema = z
  .strictObject({
    name: NAME.pipe(z.string().trim().min(1).max(120)).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Send at least one field to change.');
export type KnowledgeBasePatch = z.infer<typeof KnowledgeBasePatchSchema>;

// ── Answers from documents (Docs in the message box) ────────────────────────────────────────

/**
 * The documents a message is answered from (ARCHITECTURE §9): every ready document, or the
 * documents chosen and those in the knowledge bases chosen. Only the sender's own documents are
 * ever searched; an id that isn't theirs finds nothing.
 */
export const DocumentScopeSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('all') }),
  z
    .strictObject({
      scope: z.literal('chosen'),
      documentIds: z.array(z.uuid()).max(DOCUMENT_LIMITS.maxDocuments).default([]),
      knowledgeBaseIds: z.array(z.uuid()).max(KNOWLEDGE_BASE_LIMIT).default([]),
    })
    .refine(
      (chosen) => chosen.documentIds.length + chosen.knowledgeBaseIds.length > 0,
      'Choose a document or a knowledge base.',
    ),
]);
export type DocumentScope = z.infer<typeof DocumentScopeSchema>;
