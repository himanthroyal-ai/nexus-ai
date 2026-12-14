import { imageInfo, shownImageIds, type ChatImage } from '@nexus/core';
import { IMAGE_LIMITS } from '@nexus/shared';
import type { Db } from '../db/client';
import type { DocumentFiles } from '../db/system-repo';
import type { ThreadRow } from '../db/turn-repo';
import { log, serializeError } from '../log';

/** The images a prompt shows, by id, as read from Storage. */
export type PromptImages = ReadonlyMap<string, ChatImage>;

/** Bytes per piece when encoding: String.fromCharCode takes its arguments on the stack. */
const BASE64_PIECE = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += BASE64_PIECE) {
    binary += String.fromCharCode(...bytes.subarray(start, start + BASE64_PIECE));
  }
  return btoa(binary);
}

/**
 * Reads the images a turn's prompt shows (shownImageIds): which they are, as the user (Row
 * Level Security shows only their own, so an id in a message can't reach anyone else's), then
 * each file, with the secret key, from the path the database gave. A file must still begin the
 * picture its row says. One that can't be read is left out, and the prompt names it instead;
 * nothing here fails the turn.
 */
export async function loadPromptImages(
  db: Db,
  files: Pick<DocumentFiles, 'readStart'>,
  thread: readonly ThreadRow[],
  traceId: string,
): Promise<PromptImages> {
  const ids = [...shownImageIds(thread.map((row) => ({ images: row.images ?? [] })))];
  const images = new Map<string, ChatImage>();
  if (ids.length === 0) return images;
  const { data, error } = await db
    .from('attachments')
    .select('id, storage_path, mime_type, size_bytes')
    .in('id', ids)
    .eq('status', 'ready');
  if (error) {
    log('warn', 'images_not_read', { traceId, error: serializeError(error) });
    return images;
  }
  const read = await Promise.all(
    data.map(async (row) => {
      try {
        const bytes = await files.readStart(
          row.storage_path,
          Math.min(row.size_bytes, IMAGE_LIMITS.maxFileBytes),
        );
        const info = bytes && imageInfo(bytes);
        if (!bytes || info?.mimeType !== row.mime_type) return undefined;
        return [row.id, { mimeType: info.mimeType, data: toBase64(bytes) }] as const;
      } catch (failure) {
        log('warn', 'image_not_read', { traceId, error: serializeError(failure) });
        return undefined;
      }
    }),
  );
  for (const entry of read) if (entry) images.set(entry[0], entry[1]);
  if (images.size < ids.length) {
    log('warn', 'images_missing', { traceId, shown: images.size, wanted: ids.length });
  }
  return images;
}
