import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AppError, IMAGE_INFO_BYTES, imageInfo } from '@nexus/core';
import {
  AttachmentCreateSchema,
  AttachmentFileSchema,
  AttachmentStartSchema,
  IMAGE_LIMITS,
  IMAGE_PROBLEMS,
  ImageMimeTypeSchema,
  MessageImageSchema,
  type ImageProblem,
  type MessageImage,
} from '@nexus/shared';
import type { Tables } from '../db/database.types';
import { dbFailure } from '../db/errors';
import {
  ATTACHMENT_NOT_FOUND,
  attachmentFiles,
  systemRepo,
  type DocumentFiles,
} from '../db/system-repo';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { log, serializeError } from '../log';
import { requireUser, type AuthOptions } from '../middleware/auth';
import type { AuthedEnv } from '../types';
import { BEARER, errorContent, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

/** How long a link to an image's file works. */
export const IMAGE_LINK_SECONDS = 60;

export const IMAGE_NOT_ARRIVED = 'The picture hasn’t arrived yet. Upload it, then finish.';
export const IMAGE_NOT_READY = 'This picture hasn’t finished uploading.';

const COLUMNS = 'id, conversation_id, storage_path, mime_type, size_bytes, status, width, height';

const IdParams = z.object({ id: z.uuid() });

export const startAttachmentRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Attachments'],
  summary: 'Attach a picture',
  description:
    'Starts a picture for a message, within the limits, and gives a link to upload its file ' +
    'to private storage. The browser shrinks the picture and saves it again first, which ' +
    'drops its location and camera details. Pictures never sent are deleted after a day.',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: AttachmentCreateSchema } }, required: true },
  },
  responses: {
    201: {
      description: 'The picture, and where to upload it.',
      content: { 'application/json': { schema: AttachmentStartSchema } },
    },
    ...SIGNED_IN_ERRORS,
    403: { description: 'The account has not finished onboarding.', content: errorContent },
    409: {
      description: 'Too many pictures wait to be sent, or they take all the space allowed.',
      content: errorContent,
    },
    429: { description: 'Today’s pictures are used up.', content: errorContent },
  },
});

export const completeAttachmentRoute = createRoute({
  method: 'post',
  path: '/{id}/complete',
  tags: ['Attachments'],
  summary: 'Finish attaching a picture',
  description:
    'Reads the file that arrived: it must be a PNG, JPEG or WebP picture of the type declared, ' +
    'at most 5 MB and 2,048 pixels on a side. A file that isn’t is deleted with its picture. ' +
    'Finishing a ready picture again changes nothing.',
  security: BEARER,
  request: { params: IdParams },
  responses: {
    200: {
      description: 'The picture, ready to send.',
      content: { 'application/json': { schema: MessageImageSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
    409: { description: 'The file hasn’t arrived yet.', content: errorContent },
  },
});

export const attachmentFileRoute = createRoute({
  method: 'get',
  path: '/{id}/file',
  tags: ['Attachments'],
  summary: 'A link to a picture',
  description: 'The link works for a minute.',
  security: BEARER,
  request: { params: IdParams },
  responses: {
    200: {
      description: 'The link.',
      content: { 'application/json': { schema: AttachmentFileSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const deleteAttachmentRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Attachments'],
  summary: 'Remove a picture before sending it',
  description: 'A sent picture stays with its conversation, and goes when it is deleted.',
  security: BEARER,
  request: { params: IdParams },
  responses: {
    204: { description: 'Deleted.' },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
    409: { description: 'The picture was sent.', content: errorContent },
  },
});

type AttachmentRow = Pick<
  Tables<'attachments'>,
  | 'id'
  | 'conversation_id'
  | 'storage_path'
  | 'mime_type'
  | 'size_bytes'
  | 'status'
  | 'width'
  | 'height'
>;

function toImage(row: Pick<AttachmentRow, 'id' | 'mime_type' | 'width' | 'height'>): MessageImage {
  return {
    id: row.id,
    mimeType: ImageMimeTypeSchema.parse(row.mime_type),
    width: row.width ?? 1,
    height: row.height ?? 1,
  };
}

/** A type as declared, without parameters such as a charset. */
function baseType(declared: string): string {
  return (declared.split(';')[0] ?? '').trim().toLowerCase();
}

/** What arrived: its size in bytes and pixels, or why it isn't the picture declared. */
type Arrived =
  | { readonly sizeBytes: number; readonly width: number; readonly height: number }
  | 'missing'
  | ImageProblem;

/**
 * Reads the file that arrived (SECURITY §11): its size and declared type as stored, then its
 * own first bytes, which must begin a picture of that type, of a size the limits allow.
 */
async function arrivedImage(files: DocumentFiles, row: AttachmentRow): Promise<Arrived> {
  const stored = await files.stat(row.storage_path);
  if (!stored) return 'missing';
  if (stored.size > IMAGE_LIMITS.maxFileBytes) return 'too_large';
  if (baseType(stored.contentType) !== row.mime_type) return 'type_mismatch';
  const head = await files.readStart(row.storage_path, IMAGE_INFO_BYTES);
  if (!head) return 'missing';
  const info = imageInfo(head);
  if (!info) return 'unreadable';
  if (info.mimeType !== row.mime_type) return 'type_mismatch';
  if (Math.max(info.width, info.height) > IMAGE_LIMITS.maxSide) return 'too_many_pixels';
  return { sizeBytes: stored.size, width: info.width, height: info.height };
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
    log('warn', 'image_file_not_deleted', { traceId, error: serializeError(error) });
  }
}

/**
 * /api/v1/attachments: pictures for messages (ARCHITECTURE §9, Images). The server starts,
 * checks and deletes them through system functions that keep each person within their limits;
 * reads run with the caller's token, so Row Level Security applies. A message sends them by id
 * (SendMessage.attachments).
 */
export function attachmentRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  /** The caller's picture, or not found. */
  const ownImage = async (
    accessToken: string,
    env: Cloudflare.Env,
    id: string,
  ): Promise<AttachmentRow> => {
    const { data, error, status } = await userDb(env, accessToken)
      .from('attachments')
      .select(COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw dbFailure(error, status, { notFound: ATTACHMENT_NOT_FOUND });
    if (!data) throw new AppError('not_found', ATTACHMENT_NOT_FOUND);
    return data;
  };

  app.openapi(startAttachmentRoute, async (c) => {
    const { user, traceId } = c.var;
    const { mimeType, sizeBytes } = c.req.valid('json');
    const image = await systemRepo(c.env).createAttachment(user.id, mimeType, sizeBytes);
    const url = await attachmentFiles(c.env).signUpload(image.storage_path);
    log('info', 'image_started', { traceId, bytes: sizeBytes, type: mimeType });
    return c.json({ id: image.id, upload: { url, contentType: image.mime_type } }, 201);
  });

  app.openapi(completeAttachmentRoute, async (c) => {
    const { user, traceId } = c.var;
    const { id } = c.req.valid('param');
    const row = await ownImage(user.accessToken, c.env, id);
    if (row.status === 'ready') return c.json(toImage(row), 200);

    const files = attachmentFiles(c.env);
    const arrived = await arrivedImage(files, row);
    if (arrived === 'missing') throw new AppError('conflict', IMAGE_NOT_ARRIVED);
    const system = systemRepo(c.env);
    if (typeof arrived === 'string') {
      await system.deleteAttachment(user.id, id);
      await removeFiles(files, [row.storage_path], traceId);
      log('info', 'image_refused', { traceId, reason: arrived });
      throw new AppError('bad_request', IMAGE_PROBLEMS[arrived]);
    }
    const ready = await system.finishAttachment(user.id, id, arrived);
    log('info', 'image_ready', {
      traceId,
      bytes: ready.size_bytes,
      width: ready.width,
      height: ready.height,
    });
    return c.json(toImage(ready), 200);
  });

  app.openapi(attachmentFileRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const row = await ownImage(user.accessToken, c.env, id);
    if (row.status !== 'ready') throw new AppError('not_found', IMAGE_NOT_READY);
    const url = await attachmentFiles(c.env).signDownload(row.storage_path, IMAGE_LINK_SECONDS);
    if (url === null) throw new AppError('not_found', ATTACHMENT_NOT_FOUND);
    return c.json({ url }, 200);
  });

  app.openapi(deleteAttachmentRoute, async (c) => {
    const { user, traceId } = c.var;
    const { id } = c.req.valid('param');
    const path = await systemRepo(c.env).deleteAttachment(user.id, id);
    await removeFiles(attachmentFiles(c.env), [path], traceId);
    log('info', 'image_deleted', { traceId });
    return c.body(null, 204);
  });

  return app;
}
