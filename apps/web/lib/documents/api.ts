import {
  DocumentChunksStoredSchema,
  DocumentFileSchema,
  DocumentListSchema,
  DocumentPassagesSchema,
  DocumentSchema,
  DocumentStartSchema,
  KnowledgeBaseListSchema,
  KnowledgeBaseSchema,
  type DocumentChunkInput,
  type DocumentCreate,
  type DocumentItem,
  type DocumentList,
  type DocumentPassages,
  type DocumentStart,
  type KnowledgeBase,
  type KnowledgeBaseCreate,
  type KnowledgeBaseList,
  type KnowledgeBasePatch,
} from '@nexus/shared';
import { z } from 'zod';
import { apiRequest, type RequestOptions } from '@/lib/api';

/** The document and knowledge base API (/api/v1/documents, /api/v1/knowledge-bases). */

const documentPath = (id: string) => `/api/v1/documents/${encodeURIComponent(id)}`;
const knowledgeBasePath = (id: string) => `/api/v1/knowledge-bases/${encodeURIComponent(id)}`;

/** Embedding a batch can take the server up to 15 s, after its checks. */
const INDEX_TIMEOUT_MS = 30_000;
/** Finishing reads the start of the file back from storage. */
const COMPLETE_TIMEOUT_MS = 20_000;

/** Every document, newest first, with the limits they count against. */
export function listDocuments(options?: RequestOptions): Promise<DocumentList> {
  return apiRequest('/api/v1/documents', DocumentListSchema, options);
}

/**
 * Starts a document from a file read in the browser, or finds the one the same file started:
 * ready, or to resume with the passages it still needs.
 */
export function startDocument(
  body: DocumentCreate,
  options?: RequestOptions,
): Promise<DocumentStart> {
  return apiRequest('/api/v1/documents', DocumentStartSchema, {
    timeoutMs: 15_000,
    ...options,
    method: 'POST',
    body,
  });
}

/** Indexes a batch of passages; resolves to how many the document has now. */
export async function indexPassages(
  id: string,
  chunks: readonly DocumentChunkInput[],
  options?: RequestOptions,
): Promise<number> {
  const { stored } = await apiRequest(`${documentPath(id)}/chunks`, DocumentChunksStoredSchema, {
    timeoutMs: INDEX_TIMEOUT_MS,
    ...options,
    method: 'POST',
    body: { chunks },
  });
  return stored;
}

/** Checks the file that arrived against the one that was read, and makes the document ready. */
export function completeDocument(id: string, options?: RequestOptions): Promise<DocumentItem> {
  return apiRequest(`${documentPath(id)}/complete`, DocumentSchema, {
    timeoutMs: COMPLETE_TIMEOUT_MS,
    ...options,
    method: 'POST',
  });
}

export function renameDocument(
  id: string,
  title: string,
  options?: RequestOptions,
): Promise<DocumentItem> {
  return apiRequest(documentPath(id), DocumentSchema, {
    ...options,
    method: 'PATCH',
    body: { title },
  });
}

/** Deletes a document with its passages, its places in knowledge bases and its file. */
export async function deleteDocument(id: string, options?: RequestOptions): Promise<void> {
  await apiRequest(documentPath(id), z.undefined(), { ...options, method: 'DELETE' });
}

/** A link to the document's file, for a minute: to open it, or to save it under its name. */
export async function documentFileUrl(
  id: string,
  { download = false }: { readonly download?: boolean } = {},
  options?: RequestOptions,
): Promise<string> {
  const query = download ? '?download=1' : '';
  const { url } = await apiRequest(`${documentPath(id)}/file${query}`, DocumentFileSchema, options);
  return url;
}

/** Up to `limit` of a document's passages, in order from the one numbered `from`. */
export function listPassages(
  id: string,
  { from = 0, limit = 20 }: { readonly from?: number; readonly limit?: number } = {},
  options?: RequestOptions,
): Promise<DocumentPassages> {
  const query = new URLSearchParams({ from: String(from), limit: String(limit) });
  return apiRequest(
    `${documentPath(id)}/chunks?${query.toString()}`,
    DocumentPassagesSchema,
    options,
  );
}

// ── Knowledge bases ─────────────────────────────────────────────────────────────────────────

export function listKnowledgeBases(options?: RequestOptions): Promise<KnowledgeBaseList> {
  return apiRequest('/api/v1/knowledge-bases', KnowledgeBaseListSchema, options);
}

export function createKnowledgeBase(
  body: KnowledgeBaseCreate,
  options?: RequestOptions,
): Promise<KnowledgeBase> {
  return apiRequest('/api/v1/knowledge-bases', KnowledgeBaseSchema, {
    ...options,
    method: 'POST',
    body,
  });
}

export function updateKnowledgeBase(
  id: string,
  patch: KnowledgeBasePatch,
  options?: RequestOptions,
): Promise<KnowledgeBase> {
  return apiRequest(knowledgeBasePath(id), KnowledgeBaseSchema, {
    ...options,
    method: 'PATCH',
    body: patch,
  });
}

export async function deleteKnowledgeBase(id: string, options?: RequestOptions): Promise<void> {
  await apiRequest(knowledgeBasePath(id), z.undefined(), { ...options, method: 'DELETE' });
}

/** Puts a document in a knowledge base, or takes it out. */
export async function setInKnowledgeBase(
  knowledgeBaseId: string,
  documentId: string,
  inside: boolean,
  options?: RequestOptions,
): Promise<void> {
  await apiRequest(
    `${knowledgeBasePath(knowledgeBaseId)}/documents/${encodeURIComponent(documentId)}`,
    z.undefined(),
    { ...options, method: inside ? 'PUT' : 'DELETE' },
  );
}
