import { documentFileUrl } from './api';

/**
 * Document files opened in the viewer, kept in this browser's Cache Storage so opening one again
 * downloads nothing (Storage egress is a free-tier limit). One cache per signed-in user; caches
 * of anyone else are removed whenever who is signed in changes, and all of them on sign-out.
 */
const PREFIX = 'nexus-document-files:';

/** Cache entries need an http(s) URL: this one is never fetched. */
const entry = (documentId: string) =>
  new URL(`/document-files/${encodeURIComponent(documentId)}`, location.origin).href;

const available = () => typeof caches !== 'undefined';

async function openCache(userId: string): Promise<Cache | null> {
  if (!available()) return null;
  // Private windows may refuse Cache Storage: then files are downloaded each time.
  return caches.open(PREFIX + userId).catch(() => null);
}

/** A document's file: from this browser if it was opened before, else downloaded once. */
export async function documentFile(
  userId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const cache = await openCache(userId);
  const key = entry(documentId);
  const kept = await cache?.match(key).catch(() => undefined);
  if (kept) return kept.arrayBuffer();

  const url = await documentFileUrl(documentId, {}, signal ? { signal } : undefined);
  const response = await fetch(url, signal ? { signal } : {});
  if (!response.ok) throw new Error(`The file couldn’t be downloaded (${String(response.status)})`);
  const bytes = await response.arrayBuffer();
  await cache
    ?.put(key, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }))
    .catch(() => undefined);
  return bytes;
}

/** A deleted document's file goes from every cache in this browser. */
export async function forgetDocumentFile(documentId: string): Promise<void> {
  if (!available()) return;
  const names = (await caches.keys().catch(() => [])).filter((name) => name.startsWith(PREFIX));
  await Promise.all(
    names.map(async (name) => {
      const cache = await caches.open(name);
      await cache.delete(entry(documentId));
    }),
  ).catch(() => undefined);
}

/** Removes every user's kept files but `keepUserId`'s; all of them without one (signed out). */
export async function forgetDocumentFiles(keepUserId?: string): Promise<void> {
  if (!available()) return;
  const names = (await caches.keys().catch(() => [])).filter(
    (name) => name.startsWith(PREFIX) && name !== PREFIX + (keepUserId ?? ''),
  );
  await Promise.all(names.map((name) => caches.delete(name))).catch(() => undefined);
}
