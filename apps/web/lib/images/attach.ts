import type { MessageImage } from '@nexus/shared';
import { ApiError } from '@/lib/api';
import { uploadWithProgress, type FileUploader } from '@/lib/documents/upload';
import { completeAttachment, deleteAttachment, startAttachment } from './api';
import { preparePicture, PictureProblemError, type PreparedPicture } from './prepare';

/** What attaching a picture uses, replaced in tests. */
export interface AttachDependencies {
  readonly prepare: (file: File) => Promise<PreparedPicture>;
  readonly start: typeof startAttachment;
  readonly upload: FileUploader;
  readonly complete: typeof completeAttachment;
  readonly remove: typeof deleteAttachment;
}

const DEFAULTS: AttachDependencies = {
  prepare: (file) => preparePicture(file),
  start: startAttachment,
  upload: uploadWithProgress,
  complete: completeAttachment,
  remove: deleteAttachment,
};

export interface AttachedPicture {
  /** The picture, ready to send with a message. */
  readonly image: MessageImage;
  /** The file as uploaded, to show at once. */
  readonly file: Blob;
}

export interface AttachOptions {
  readonly signal?: AbortSignal;
  /** The share of the upload sent, 0 to 1. */
  readonly onProgress?: (fraction: number) => void;
  /** The picture as it will be uploaded, once the browser has read and saved it again. */
  readonly onPrepared?: (file: Blob) => void;
  readonly dependencies?: Partial<AttachDependencies>;
}

/**
 * Attaches a picture for the next message: shrinks it and saves it again in the browser, starts
 * it on the server, uploads it to private storage, and has the server read what arrived.
 * Rejects with a PictureProblemError when the picture can't be attached, an ApiError when the
 * server refused (a limit reached: its message says what to do), an UploadFailedError, or the
 * signal's reason when cancelled. A picture started but not finished is deleted again, so it
 * doesn't count against the limits.
 */
export async function attachPicture(
  file: File,
  options: AttachOptions = {},
): Promise<AttachedPicture> {
  const deps: AttachDependencies = { ...DEFAULTS, ...options.dependencies };
  const signal = options.signal ?? new AbortController().signal;
  const prepared = await deps.prepare(file);
  signal.throwIfAborted();
  options.onPrepared?.(prepared.blob);
  const started = await deps.start(
    { mimeType: prepared.mimeType, sizeBytes: prepared.blob.size },
    { signal },
  );
  try {
    await deps.upload(started.upload.url, prepared.blob, started.upload.contentType, {
      signal,
      onProgress: (sent) => options.onProgress?.(sent / Math.max(1, prepared.blob.size)),
    });
    const image = await deps.complete(started.id, { signal });
    return { image, file: prepared.blob };
  } catch (error) {
    // A file the server refused is deleted with its picture already.
    const refused = error instanceof ApiError && error.status === 400;
    if (!refused) await deps.remove(started.id).catch(() => undefined);
    throw error;
  }
}

/** What the message box says about a picture that couldn't be attached. */
export function attachFailureMessage(error: unknown): string {
  if (error instanceof PictureProblemError || error instanceof ApiError) return error.message;
  if (error instanceof Error && error.name === 'UploadFailedError') return error.message;
  return 'The picture couldn’t be attached. Try again.';
}
