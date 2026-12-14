import { attachmentFileUrl } from './api';

/**
 * Pictures shown in messages, kept in this browser's Cache Storage so showing one again
 * downloads nothing (Storage egress is a free-tier limit), and as object URLs for this tab. One
 * cache per signed-in user, as for document files: others' are removed whenever who is signed in
 * changes, and all of them on sign-out.
 */
const PREFIX = 'nexus-image-files:';

/** Object URLs made in this tab, by user and picture. */
const shown = new Map<string, Promise<string>>();

const key = (userId: string, imageId: string) => `${userId}/${imageId}`;

/** Cache entries need an http(s) URL: this one is never fetched. */
const entry = (imageId: string) =>
  new URL(`/image-files/${encodeURIComponent(imageId)}`, location.origin).href;

const available = () => typeof caches !== 'undefined';

async function openCache(userId: string): Promise<Cache | null> {
  if (!available()) return null;
  return caches.open(PREFIX + userId).catch(() => null);
}

/** A picture just uploaded: shown from the file at hand, without downloading it again. */
export function rememberPicture(userId: string, imageId: string, file: Blob): void {
  shown.set(key(userId, imageId), Promise.resolve(URL.createObjectURL(file)));
  void openCache(userId).then((cache) =>
    cache
      ?.put(entry(imageId), new Response(file, { headers: { 'content-type': file.type } }))
      .catch(() => undefined),
  );
}

async function download(userId: string, imageId: string): Promise<string> {
  const cache = await openCache(userId);
  const kept = await cache?.match(entry(imageId)).catch(() => undefined);
  if (kept) return URL.createObjectURL(await kept.blob());
  const url = await attachmentFileUrl(imageId);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`The picture couldn’t be downloaded (${String(response.status)})`);
  }
  const file = await response.blob();
  await cache
    ?.put(entry(imageId), new Response(file, { headers: { 'content-type': file.type } }))
    .catch(() => undefined);
  return URL.createObjectURL(file);
}

/** An object URL for a picture: from this tab or this browser if seen before, else downloaded. */
export function pictureUrl(userId: string, imageId: string): Promise<string> {
  const id = key(userId, imageId);
  const known = shown.get(id);
  if (known) return known;
  const loading = download(userId, imageId);
  shown.set(id, loading);
  // A failed download may work next time.
  loading.catch(() => {
    if (shown.get(id) === loading) shown.delete(id);
  });
  return loading;
}

/** Removes every user's kept pictures but `keepUserId`'s; all of them without one. */
export async function forgetPictureFiles(keepUserId?: string): Promise<void> {
  for (const [id, url] of shown) {
    if (keepUserId === undefined || !id.startsWith(`${keepUserId}/`)) {
      shown.delete(id);
      void url.then(
        (value) => {
          URL.revokeObjectURL(value);
        },
        () => undefined,
      );
    }
  }
  if (!available()) return;
  const names = (await caches.keys().catch(() => [])).filter(
    (name) => name.startsWith(PREFIX) && name !== PREFIX + (keepUserId ?? ''),
  );
  await Promise.all(names.map((name) => caches.delete(name))).catch(() => undefined);
}
