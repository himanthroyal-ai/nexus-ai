import {
  DOCUMENT_LIMITS,
  DocumentSchema,
  DocumentStartSchema,
  type DocumentChunkInput,
} from '@nexus/shared';
import type { CorpusDocument } from './documents';

/**
 * Indexing the fixture corpus through the API, as the browser does (apps/web/lib/documents/
 * upload.ts): start the document, send the file to its signed upload address, send the
 * passages in batches, then complete it. The caller supplies how to reach the API, so the
 * API's live tests (inside workerd) and the answers evaluation (in Node) share it.
 */

/** A request to the API as the test user: a path under /api/v1, and a JSON body. */
export type ApiCall = (
  path: string,
  init?: { readonly method?: string; readonly body?: unknown },
) => Promise<Response>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Statuses worth another try: a passage batch claimed by an earlier try, or a limit hit. */
const RETRY = new Set([409, 429, 503]);

/** The response's JSON, after up to three more tries on a status worth retrying. */
export async function apiJson(api: ApiCall, what: string, ...request: Parameters<ApiCall>) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await api(...request);
    if (response.ok) return response.status === 204 ? undefined : response.json();
    const body = await response.text();
    if (attempt >= 3 || !RETRY.has(response.status)) {
      throw new Error(`${what}: ${String(response.status)} ${body.slice(0, 300)}`);
    }
    await sleep(2_000 * (attempt + 1));
  }
}

/** Passages in batches the API takes: at most `chunkBatchSize` and `chunkBatchBytes` each. */
export function passageBatches(passages: readonly DocumentChunkInput[]): DocumentChunkInput[][] {
  const encoder = new TextEncoder();
  const overhead = encoder.encode('{"chunks":[]}').length;
  const batches: DocumentChunkInput[][] = [];
  let batch: DocumentChunkInput[] = [];
  let bytes = overhead;
  for (const passage of passages) {
    const size = encoder.encode(JSON.stringify(passage)).length + 1;
    if (
      batch.length > 0 &&
      (batch.length >= DOCUMENT_LIMITS.chunkBatchSize ||
        bytes + size > DOCUMENT_LIMITS.chunkBatchBytes)
    ) {
      batches.push(batch);
      batch = [];
      bytes = overhead;
    }
    batch.push(passage);
    bytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Adds a corpus document through the API and waits until it is ready; resolves to its id. */
export async function indexDocument(
  api: ApiCall,
  document: CorpusDocument,
  bytes: Uint8Array,
  send: typeof fetch = fetch,
): Promise<string> {
  const started = DocumentStartSchema.parse(
    await apiJson(api, `Starting ${document.file}`, '/documents', {
      method: 'POST',
      body: document.create,
    }),
  );
  const { id } = started.document;
  if (started.outcome === 'exists') return id;
  if (started.upload) {
    const response = await send(started.upload.url, {
      method: 'PUT',
      headers: { 'content-type': started.upload.contentType },
      body: bytes,
    });
    // 409: an earlier try got the file there.
    if (!response.ok && response.status !== 409) {
      throw new Error(`Uploading ${document.file}: ${String(response.status)}`);
    }
  }
  const stored = new Set(started.stored);
  const missing = document.passages.filter((passage) => !stored.has(passage.ordinal));
  for (const chunks of passageBatches(missing)) {
    await apiJson(api, `Indexing ${document.file}`, `/documents/${id}/chunks`, {
      method: 'POST',
      body: { chunks },
    });
  }
  const ready = DocumentSchema.parse(
    await apiJson(api, `Completing ${document.file}`, `/documents/${id}/complete`, {
      method: 'POST',
    }),
  );
  if (ready.status !== 'ready') throw new Error(`${document.file} is ${ready.status}`);
  return id;
}

/** Deletes a document with its passages and its file. */
export async function deleteDocument(api: ApiCall, id: string): Promise<void> {
  await apiJson(api, 'Deleting a document', `/documents/${id}`, { method: 'DELETE' });
}
