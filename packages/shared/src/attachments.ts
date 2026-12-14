import { z } from 'zod';

/**
 * The image types a message may send. The browser saves every attached picture again as one of
 * these (a JPEG, or a PNG when it has transparency), which drops its location and camera
 * details; the server reads each file's own bytes to be sure of its type (SECURITY §11).
 */
export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const ImageMimeTypeSchema = z.enum(IMAGE_MIME_TYPES);
export type ImageMimeType = z.infer<typeof ImageMimeTypeSchema>;

/**
 * Limits shared by the browser, the API and the database (DATABASE_DESIGN §3.2, §6). The
 * database enforces all but the browser's own size (migration
 * `20261215120000_image_attachments.sql`).
 */
export const IMAGE_LIMITS = {
  /** One file, as uploaded. */
  maxFileBytes: 5 * 1024 * 1024,
  /** Pixels on either side of a file the server accepts. */
  maxSide: 2048,
  /** Pixels on the longer side of the picture the browser sends: it shrinks larger ones. */
  browserMaxSide: 1280,
  /** A file the browser picks, before it shrinks it. */
  maxPickedBytes: 25 * 1024 * 1024,
  /** Images one message sends. */
  maxPerMessage: 4,
  /** Images one person may upload in a UTC day. */
  maxPerDay: 40,
  /** Images uploaded and not yet sent, at once. Unsent ones are deleted after a day. */
  maxUnsent: 20,
  /** All of one person's images: Storage's free 1 GB is shared by everyone. */
  maxStorageBytes: 100 * 1024 * 1024,
} as const;

/** Why an image can't be attached, with what the app tells the person. */
export const IMAGE_PROBLEMS = {
  unsupported_type: 'Only pictures (PNG, JPEG or WebP) can be attached.',
  too_large: 'Pictures can be up to 5 MB.',
  too_large_picked: 'Pictures can be up to 25 MB before they are shrunk.',
  unreadable: "This picture couldn't be read. It may be damaged.",
  type_mismatch: "This file's contents aren't the picture it says it is.",
  too_many_pixels: 'Pictures can be up to 2,048 pixels on a side.',
  too_many: 'A message can send up to 4 pictures.',
} as const;
export type ImageProblem = keyof typeof IMAGE_PROBLEMS;

// ── The attachments API (/api/v1/attachments) ───────────────────────────────────────────────

/** An image, as a message or the composer shows it. */
export const MessageImageSchema = z.object({
  id: z.uuid(),
  mimeType: ImageMimeTypeSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type MessageImage = z.infer<typeof MessageImageSchema>;

/** POST body: an image the browser has shrunk, before it is uploaded. */
export const AttachmentCreateSchema = z.strictObject({
  mimeType: ImageMimeTypeSchema,
  sizeBytes: z.number().int().min(1).max(IMAGE_LIMITS.maxFileBytes),
});
export type AttachmentCreate = z.infer<typeof AttachmentCreateSchema>;

/** The image started, and where to send its file: once, within 2 hours, with `contentType`. */
export const AttachmentStartSchema = z.object({
  id: z.uuid(),
  upload: z.object({ url: z.url(), contentType: ImageMimeTypeSchema }),
});
export type AttachmentStart = z.infer<typeof AttachmentStartSchema>;

/** A link to an image's file, for showing it: it works for a minute. */
export const AttachmentFileSchema = z.object({ url: z.url() });
export type AttachmentFile = z.infer<typeof AttachmentFileSchema>;
