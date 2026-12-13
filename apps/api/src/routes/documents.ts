import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  AppError,
  ChatModelError,
  contentProblem,
  documentTypeOf,
  injectionSignals,
  normalizeUntrusted,
  normalizeUntrustedLine,
  SNIFF_BYTES,
  type Embeddings,
} from '@nexus/core';
import {
  DOCUMENT_FAILURES,
  DOCUMENT_LIMITS,
  DOCUMENT_PROBLEMS,
  DocumentChunkBatchSchema,
  DocumentChunksStoredSchema,
  DocumentCreateSchema,
  DocumentFileSchema,
  DocumentListSchema,
  DocumentMimeTypeSchema,
  DocumentPassagesSchema,
  DocumentPatchSchema,
  DocumentSchema,
  DocumentStartSchema,
  documentFailureMessage,
  type DocumentChunkInput,
  type DocumentFailure,
  type DocumentItem,
  type DocumentPassage,
  type DocumentProblem,
  type DocumentStart,
} from '@nexus/shared';
import type { Tables } from '../db/database.types';
import { dbFailure } from '../db/errors';
import {
  DOCUMENT_NOT_FOUND,
  DOCUMENT_NOT_OPEN,
  documentFiles,
  systemRepo,
  type ChunkToSave,
  type DocumentFiles,
} from '../db/system-repo';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { log, serializeError } from '../log';
import { requireUser, type AuthOptions } from '../middleware/auth';
import { embedderFor } from '../providers/embeddings';
import type { AuthedEnv } from '../types';
import { BEARER, errorContent, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

const NAMES = 'id, title, filename, mime_type, size_bytes, status, error' as const;
const COUNTS = 'page_count, chunk_count, token_count, language, flagged_chunks' as const;
const COLUMNS = `${NAMES}, ${COUNTS}, created_at, updated_at` as const;
type DocumentRow = Pick<
  Tables<'documents'>,
  | 'id'
  | 'title'
  | 'filename'
  | 'mime_type'
  | 'size_bytes'
  | 'status'
  | 'error'
  | 'page_count'
  | 'chunk_count'
  | 'token_count'
  | 'language'
  | 'flagged_chunks'
  | 'created_at'
  | 'updated_at'
>;

/** How long embedding a batch may take: up to 16 passages, in one call. */
export const INDEX_EMBEDDING_TIMEOUT_MS = 15_000;
/** How long a link to a document's file works. */
export const FILE_LINK_SECONDS = 60;

export const INDEXING_UNAVAILABLE =
  'Documents can’t be indexed right now. Try again in a few minutes.';
export const INDEXING_PAUSED =
  'NEXUS’s free allowance for indexing documents is used up for today. Indexing can go on ' +
  'after midnight UTC.';
export const FILE_NOT_ARRIVED = 'The file hasn’t arrived yet. Upload it, then finish.';
export const FILE_NOT_KEPT =
  'This document’s file isn’t here: it hasn’t arrived yet, or the document failed.';

const IdParams = z.object({ id: z.uuid() });

const documentResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: DocumentSchema } },
});
const startResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: DocumentStartSchema } },
});

export const listDocumentsRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Documents'],
  summary: 'Your documents',
  description:
    'Every document, newest first: ready ones, those still being added, and failed ones with ' +
    'why. With the limits they count against.',
  security: BEARER,
  responses: {
    200: {
      description: 'The documents and the limits.',
      content: { 'application/json': { schema: DocumentListSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const startDocumentRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Documents'],
  summary: 'Add a document',
  description:
    'Starts a document from a file the browser has read, within the limits, and gives a link ' +
    'to upload the file to private storage. The same file again finds the document it started, ' +
    'so an interrupted upload resumes where it stopped.',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: DocumentCreateSchema } }, required: true },
  },
  responses: {
    200: startResponse('The file was added before: it is ready, or resumes.'),
    201: startResponse('A new document, or a failed or differently read one started over.'),
    ...SIGNED_IN_ERRORS,
    403: { description: 'The account has not finished onboarding.', content: errorContent },
    409: {
      description: 'A limit is reached: documents, passages or file space.',
      content: errorContent,
    },
    429: { description: 'Today’s passages to index are used up.', content: errorContent },
  },
});

export const indexChunksRoute = createRoute({
  method: 'post',
  path: '/{id}/chunks',
  tags: ['Documents'],
  summary: 'Index a batch of passages',
  description:
    'Up to 16 passages, as the browser cut them. Each is cleaned again (hidden characters out, ' +
    'chat-template tokens defused), marked when it reads like instructions to a model, embedded ' +
    'and saved. Passages already saved are skipped, so a batch can be sent again. One batch at ' +
    'a time per document.',
  security: BEARER,
  request: {
    params: IdParams,
    body: { content: { 'application/json': { schema: DocumentChunkBatchSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'How many passages the document has now.',
      content: { 'application/json': { schema: DocumentChunksStoredSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
    409: {
      description:
        'Another batch of the document is being indexed (retry in a moment), or the document ' +
        'is no longer being added.',
      content: errorContent,
    },
    429: {
      description: 'The free allowance for indexing is used up until midnight UTC.',
      content: errorContent,
    },
  },
});

export const completeDocumentRoute = createRoute({
  method: 'post',
  path: '/{id}/complete',
  tags: ['Documents'],
  summary: 'Finish adding a document',
  description:
    'Checks the file that arrived (its size, type and first bytes) against the file that was ' +
    'read, then makes the document searchable. A file that doesn’t match fails the document ' +
    'and is deleted. Finishing a ready document again changes nothing.',
  security: BEARER,
  request: { params: IdParams },
  responses: {
    200: documentResponse('The document, ready.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
    409: {
      description:
        'The file or some passages haven’t arrived, or the document is no longer being added.',
      content: errorContent,
    },
  },
});

export const renameDocumentRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Documents'],
  summary: 'Rename a document',
  description:
    'Answers cite the new title. The passages aren’t indexed again: they keep the title they ' +
    'were indexed with.',
  security: BEARER,
  request: {
    params: IdParams,
    body: { content: { 'application/json': { schema: DocumentPatchSchema } }, required: true },
  },
  responses: {
    200: documentResponse('The document after the change.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const deleteDocumentRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Documents'],
  summary: 'Delete a document',
  description:
    'Deletes the document, its passages, its places in knowledge bases and its file. The audit ' +
    'log records that one was deleted, with its size, never its name.',
  security: BEARER,
  request: { params: IdParams },
  responses: { 204: { description: 'Deleted.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

export const documentFileRoute = createRoute({
  method: 'get',
  path: '/{id}/file',
  tags: ['Documents'],
  summary: 'A link to the document’s file',
  description:
    'The link works for a minute. With `download=1`, it saves the file under its own name ' +
    'rather than opening it.',
  security: BEARER,
  request: {
    params: IdParams,
    query: z.object({ download: z.enum(['0', '1']).optional() }),
  },
  responses: {
    200: {
      description: 'The link.',
      content: { 'application/json': { schema: DocumentFileSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const listPassagesRoute = createRoute({
  method: 'get',
  path: '/{id}/chunks',
  tags: ['Documents'],
  summary: 'A document’s passages',
  description:
    'Its passages in order, as they were indexed, from the one numbered `from`: for the ' +
    'Knowledge page’s preview and the document viewer. With how many it has in all.',
  security: BEARER,
  request: {
    params: IdParams,
    query: z.object({
      from: z.coerce.number().int().min(0).max(DOCUMENT_LIMITS.maxChunks).default(0),
      limit: z.coerce.number().int().min(1).max(DOCUMENT_LIMITS.maxPassagesPerRead).default(20),
    }),
  },
  responses: {
    200: {
      description: 'The passages, and how many there are.',
      content: { 'application/json': { schema: DocumentPassagesSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

const PASSAGE_COLUMNS =
  'ordinal, content, heading_path, page_start, page_end, token_count, flagged' as const;
type PassageRow = Pick<
  Tables<'document_chunks'>,
  'ordinal' | 'content' | 'heading_path' | 'page_start' | 'page_end' | 'token_count' | 'flagged'
>;

function toPassage(row: PassageRow): DocumentPassage {
  return {
    ordinal: row.ordinal,
    content: row.content,
    headingPath: row.heading_path,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    tokenCount: row.token_count ?? 0,
    flagged: row.flagged,
  };
}

function iso(timestamp: string): string {
  return new Date(timestamp).toISOString();
}

function toDocument(row: DocumentRow): DocumentItem {
  return DocumentSchema.parse({
    id: row.id,
    title: row.title,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    status: row.status,
    error: row.error,
    pageCount: row.page_count,
    chunkCount: row.chunk_count,
    tokenCount: row.token_count,
    language: row.language,
    flaggedChunks: row.flagged_chunks,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

/** A name a person typed: cleaned, as it reaches embeddings and prompts, and not left empty. */
function cleanName(value: string, empty: string): string {
  const name = normalizeUntrustedLine(value);
  if (name === '') throw new AppError('bad_request', empty);
  return name;
}

interface CleanPassage {
  readonly chunk: Omit<ChunkToSave, 'vector'>;
  /** What is embedded and checked for instructions: the heading path, then the text. */
  readonly text: string;
}

/**
 * A passage as the server saves it: cleaned again whatever the browser did (SECURITY §6.2), and
 * marked when it reads like instructions to a model (§6.4). Text the browser cleaned comes out
 * the same, so its place in the document still holds.
 */
function cleanPassage(input: DocumentChunkInput): CleanPassage {
  const content = normalizeUntrusted(input.content);
  if (content.trim() === '') throw new AppError('bad_request', 'A passage has no text.');
  const heading = input.headingPath === null ? '' : normalizeUntrustedLine(input.headingPath);
  const headingPath = heading === '' ? null : heading;
  const text = headingPath === null ? content : `${headingPath}\n${content}`;
  return {
    chunk: {
      ordinal: input.ordinal,
      content,
      tokenCount: input.tokenCount,
      pageStart: input.pageStart,
      pageEnd: input.pageEnd,
      headingPath,
      charStart: input.charStart,
      charEnd: input.charEnd,
      flagged: injectionSignals(text).length > 0,
    },
    text,
  };
}

function indexingFailure(error: unknown): AppError {
  if (error instanceof ChatModelError && error.code === 'rate_limited') {
    return new AppError('quota_exhausted', INDEXING_PAUSED, { cause: error });
  }
  return new AppError('provider_unavailable', INDEXING_UNAVAILABLE, { cause: error });
}

/** A type as declared, without parameters such as a charset. */
function baseType(declared: string): string {
  return (declared.split(';')[0] ?? '').trim().toLowerCase();
}

/**
 * What is wrong with the file that arrived, if anything: it must be the file that was read (its
 * size and type), and its first bytes must fit that type (SECURITY §4). A Word file's zip
 * directory was checked in the browser, the only place that opens it.
 */
async function arrivedFileProblem(
  files: DocumentFiles,
  path: string,
  expected: Pick<DocumentRow, 'size_bytes' | 'mime_type'>,
): Promise<'missing' | DocumentProblem | DocumentFailure | undefined> {
  const stored = await files.stat(path);
  if (!stored) return 'missing';
  if (stored.size !== expected.size_bytes || baseType(stored.contentType) !== expected.mime_type) {
    return 'file_mismatch';
  }
  const head = await files.readStart(path, SNIFF_BYTES);
  if (!head) return 'missing';
  return contentProblem(DocumentMimeTypeSchema.parse(expected.mime_type), head);
}

/** Deletes files, logging a failure: the hourly cleanup deletes what is left. */
async function removeFiles(
  files: DocumentFiles,
  paths: readonly string[],
  traceId: string,
): Promise<void> {
  try {
    await files.remove(paths);
  } catch (error) {
    log('warn', 'document_file_not_deleted', { traceId, error: serializeError(error) });
  }
}

/**
 * /api/v1/documents: adding, indexing and managing documents (ARCHITECTURE §8). The browser
 * reads a file and cuts its passages; the server checks them, embeds them and saves them through
 * system functions that keep each person within their limits. Reads and renames run with the
 * caller's token, so Row Level Security applies.
 */
export function documentRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(listDocumentsRoute, async (c) => {
    const { user } = c.var;
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('documents')
      .select(COLUMNS)
      .order('created_at', { ascending: false })
      .order('id')
      .limit(DOCUMENT_LIMITS.maxDocuments);
    if (error) throw dbFailure(error, status);
    return c.json(
      {
        documents: data.map(toDocument),
        limits: {
          documents: DOCUMENT_LIMITS.maxDocuments,
          chunks: DOCUMENT_LIMITS.maxChunks,
          storageBytes: DOCUMENT_LIMITS.maxStorageBytes,
          chunksPerDay: DOCUMENT_LIMITS.maxChunksPerDay,
        },
      },
      200,
    );
  });

  app.openapi(startDocumentRoute, async (c) => {
    const { user, traceId } = c.var;
    const body = c.req.valid('json');
    const filename = cleanName(body.filename, 'The file needs a name.');
    const type = documentTypeOf(filename);
    if (type !== body.mimeType) {
      throw new AppError(
        'bad_request',
        DOCUMENT_PROBLEMS[type ? 'type_mismatch' : 'unsupported_type'],
      );
    }
    const { document, outcome, stored } = await systemRepo(c.env).createDocument(user.id, {
      ...body,
      title: cleanName(body.title, 'Give the document a title.'),
      filename,
    });

    let upload: DocumentStart['upload'] = null;
    if (outcome !== 'exists' && document.storage_path !== null) {
      const files = documentFiles(c.env);
      const path = document.storage_path;
      // A document started over may have its earlier file there, and an upload never replaces.
      if (outcome === 'created') await files.remove([path]);
      if (outcome === 'created' || !(await files.stat(path))) {
        upload = {
          url: await files.signUpload(path),
          contentType: DocumentMimeTypeSchema.parse(document.mime_type),
        };
      }
    }
    log('info', 'document_started', {
      traceId,
      outcome,
      chunks: document.chunk_count,
      bytes: document.size_bytes,
    });
    const started = { document: toDocument(document), outcome, stored, upload };
    if (outcome === 'created') return c.json(started, 201);
    return c.json(started, 200);
  });

  app.openapi(indexChunksRoute, async (c) => {
    const { user, traceId } = c.var;
    const { id } = c.req.valid('param');
    const passages = c.req.valid('json').chunks.map(cleanPassage);
    const embedder = embedderFor(c.env, { timeoutMs: INDEX_EMBEDDING_TIMEOUT_MS });
    if (!embedder) throw new AppError('provider_unavailable', INDEXING_UNAVAILABLE);

    const system = systemRepo(c.env);
    const claim = await system.claimDocumentChunks(
      user.id,
      id,
      passages.map((passage) => passage.chunk.ordinal),
    );
    if (claim.missing.length === 0) return c.json({ stored: claim.stored }, 200);
    const missing = new Set(claim.missing);
    const batch = passages.filter((passage) => missing.has(passage.chunk.ordinal));
    // The claim would run out by itself in 30 seconds; ended now, a retry needn't wait.
    const release = () =>
      system.releaseDocumentChunks(user.id, id).catch((error: unknown) => {
        log('warn', 'document_claim_not_released', { traceId, error: serializeError(error) });
      });

    const started = Date.now();
    let embedded: Embeddings;
    try {
      embedded = await embedder.embed(
        batch.map((passage) => passage.text),
        'document',
        undefined,
        batch.map(() => claim.title),
      );
    } catch (error) {
      await release();
      log('warn', 'document_chunks_not_embedded', { traceId, error: serializeError(error) });
      throw indexingFailure(error);
    }

    let saved: number | 'model_changed';
    try {
      const chunks = batch.map((passage, index): ChunkToSave => {
        const vector = embedded.vectors[index];
        if (!vector) throw new Error('The embedder returned fewer vectors than passages');
        return { ...passage.chunk, vector };
      });
      saved = await system.insertDocumentChunks(user.id, id, embedder.id, chunks);
    } catch (error) {
      await release();
      throw error;
    }
    if (saved === 'model_changed') {
      // Vectors from two models can't be compared, so the document is indexed again from the
      // start, with the current model.
      const failed = await system.failDocument(user.id, id, 'embedding_model_changed');
      if (failed.storage_path !== null) {
        await removeFiles(documentFiles(c.env), [failed.storage_path], traceId);
      }
      log('warn', 'document_failed', { traceId, reason: 'embedding_model_changed' });
      throw new AppError('conflict', DOCUMENT_FAILURES.embedding_model_changed);
    }

    try {
      await system.recordUsage(user.id, traceId, [
        {
          purpose: 'embed',
          provider: embedder.provider,
          model: embedder.id,
          inputTokens: embedded.tokens,
          outputTokens: 0,
          latencyMs: Date.now() - started,
          outcome: 'ok',
        },
      ]);
    } catch (error) {
      log('warn', 'usage_not_recorded', { traceId, error: serializeError(error) });
    }
    log('debug', 'document_chunks_indexed', {
      traceId,
      embedded: batch.length,
      stored: saved,
      tokens: embedded.tokens,
    });
    return c.json({ stored: saved }, 200);
  });

  app.openapi(completeDocumentRoute, async (c) => {
    const { user, traceId } = c.var;
    const { id } = c.req.valid('param');
    const {
      data: row,
      error,
      status,
    } = await userDb(c.env, user.accessToken)
      .from('documents')
      .select(`${COLUMNS}, storage_path`)
      .eq('id', id)
      .maybeSingle();
    if (error) throw dbFailure(error, status, { notFound: DOCUMENT_NOT_FOUND });
    if (!row) throw new AppError('not_found', DOCUMENT_NOT_FOUND);
    if (row.status === 'ready') return c.json(toDocument(row), 200);
    if (row.status === 'failed' || row.storage_path === null) {
      throw new AppError('conflict', DOCUMENT_NOT_OPEN);
    }

    const files = documentFiles(c.env);
    const problem = await arrivedFileProblem(files, row.storage_path, row);
    if (problem === 'missing') throw new AppError('conflict', FILE_NOT_ARRIVED);
    const system = systemRepo(c.env);
    if (problem) {
      await system.failDocument(user.id, id, problem);
      await removeFiles(files, [row.storage_path], traceId);
      log('info', 'document_failed', { traceId, reason: problem });
      throw new AppError('bad_request', documentFailureMessage(problem));
    }
    const ready = await system.finishDocument(user.id, id);
    log('info', 'document_ready', {
      traceId,
      chunks: ready.chunk_count,
      flagged: ready.flagged_chunks,
    });
    return c.json(toDocument(ready), 200);
  });

  app.openapi(renameDocumentRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { title } = c.req.valid('json');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('documents')
      .update({ title: cleanName(title, 'Give the document a title.') })
      .eq('id', id)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw dbFailure(error, status, { notFound: DOCUMENT_NOT_FOUND });
    if (!data) throw new AppError('not_found', DOCUMENT_NOT_FOUND);
    return c.json(toDocument(data), 200);
  });

  app.openapi(deleteDocumentRoute, async (c) => {
    const { user, traceId } = c.var;
    const { id } = c.req.valid('param');
    const path = await systemRepo(c.env).deleteDocument(user.id, id);
    if (path !== null) await removeFiles(documentFiles(c.env), [path], traceId);
    log('info', 'document_deleted', { traceId });
    return c.body(null, 204);
  });

  app.openapi(documentFileRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { download } = c.req.valid('query');
    const {
      data: row,
      error,
      status,
    } = await userDb(c.env, user.accessToken)
      .from('documents')
      .select('filename, storage_path, status')
      .eq('id', id)
      .maybeSingle();
    if (error) throw dbFailure(error, status, { notFound: DOCUMENT_NOT_FOUND });
    if (!row) throw new AppError('not_found', DOCUMENT_NOT_FOUND);
    const url =
      row.status === 'failed' || row.storage_path === null
        ? null
        : await documentFiles(c.env).signDownload(
            row.storage_path,
            FILE_LINK_SECONDS,
            download === '1' ? row.filename : undefined,
          );
    if (url === null) throw new AppError('not_found', FILE_NOT_KEPT);
    return c.json({ url }, 200);
  });

  app.openapi(listPassagesRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { from, limit } = c.req.valid('query');
    const db = userDb(c.env, user.accessToken);
    // As the user: row-level security shows only their own. The document is read too, as no
    // passages can mean none saved yet, or a document that isn't theirs.
    const [document, page, all] = await Promise.all([
      db.from('documents').select('id').eq('id', id).maybeSingle(),
      db
        .from('document_chunks')
        .select(PASSAGE_COLUMNS)
        .eq('document_id', id)
        .gte('ordinal', from)
        .order('ordinal')
        .limit(limit),
      db
        .from('document_chunks')
        .select('ordinal', { count: 'exact', head: true })
        .eq('document_id', id),
    ]);
    for (const result of [document, page, all]) {
      if (result.error) {
        throw dbFailure(result.error, result.status, { notFound: DOCUMENT_NOT_FOUND });
      }
    }
    if (!document.data) throw new AppError('not_found', DOCUMENT_NOT_FOUND);
    return c.json({ passages: (page.data ?? []).map(toPassage), total: all.count ?? 0 }, 200);
  });

  return app;
}
