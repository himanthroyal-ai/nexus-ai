import {
  AttachmentFileSchema,
  AttachmentStartSchema,
  MessageImageSchema,
  type AttachmentCreate,
  type AttachmentStart,
  type MessageImage,
} from '@nexus/shared';
import { z } from 'zod';
import { apiRequest, type RequestOptions } from '@/lib/api';

/** The pictures API (/api/v1/attachments). */

const attachmentPath = (id: string) => `/api/v1/attachments/${encodeURIComponent(id)}`;

/** Starts a picture, within the person's limits: its id, and where to upload its file. */
export function startAttachment(
  body: AttachmentCreate,
  options?: RequestOptions,
): Promise<AttachmentStart> {
  return apiRequest('/api/v1/attachments', AttachmentStartSchema, {
    timeoutMs: 15_000,
    ...options,
    method: 'POST',
    body,
  });
}

/** Has the server read the file that arrived; resolves to the picture, ready to send. */
export function completeAttachment(id: string, options?: RequestOptions): Promise<MessageImage> {
  return apiRequest(`${attachmentPath(id)}/complete`, MessageImageSchema, {
    timeoutMs: 20_000,
    ...options,
    method: 'POST',
  });
}

/** Removes a picture not sent yet, with its file. */
export async function deleteAttachment(id: string, options?: RequestOptions): Promise<void> {
  await apiRequest(attachmentPath(id), z.undefined(), { ...options, method: 'DELETE' });
}

/** A link to a picture's file, for a minute. */
export async function attachmentFileUrl(id: string, options?: RequestOptions): Promise<string> {
  const { url } = await apiRequest(`${attachmentPath(id)}/file`, AttachmentFileSchema, options);
  return url;
}
