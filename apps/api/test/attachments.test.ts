import {
  AttachmentFileSchema,
  AttachmentStartSchema,
  ErrorEnvelopeSchema,
  IMAGE_PROBLEMS,
  MessageImageSchema,
} from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { ATTACHMENT_NOT_FOUND, STORAGE_UNAVAILABLE } from '../src/db/system-repo';
import { IMAGE_NOT_ARRIVED, IMAGE_NOT_READY } from '../src/routes/attachments';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  USER_ID,
  type RecordedRequest,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

const IMAGE_ID = '00000000-0000-4000-8000-0000000000a1';
const PATH = `${USER_ID}/${IMAGE_ID}/image.png`;
const TABLE = `${PROJECT_URL}/rest/v1/attachments`;
const rpc = (name: string) => `${PROJECT_URL}/rest/v1/rpc/${name}`;
const STORAGE = `${PROJECT_URL}/storage/v1`;
const SIGN_UPLOAD = `${STORAGE}/object/upload/sign/attachments/${PATH}`;
const INFO = `${STORAGE}/object/info/attachments/${PATH}`;
const OBJECT = `${STORAGE}/object/authenticated/attachments/${PATH}`;
const SIGN = `${STORAGE}/object/sign/attachments/${PATH}`;
const REMOVE = `${STORAGE}/object/attachments`;
const UPLOAD_LINK = `/object/upload/sign/attachments/${PATH}?token=upload-token`;

/** A real 300×7 PNG, as Pillow saved it. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAASwAAAAHCAIAAAA9A+djAAAAM0lEQVR4nO3VMREAMAwDsbRAwh9KYRXGLxIB' +
      'T38+b3eAzg23ARFCzxNCTIQQEyHERAjT+sq9ARIxt/wsAAAAAElFTkSuQmCC',
  ),
  (c) => c.charCodeAt(0),
);
/** The same PNG, but saying it is 3,000 pixels wide. */
const WIDE_PNG = PNG.slice();
new DataView(WIDE_PNG.buffer).setUint32(16, 3000);
/** A JPEG's start: what a file sent as a PNG must not be. */
const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 7, 1, 44, 3, 0xff, 0xda, 0, 2, 0xff, 0xd9,
]);

function call(path: string, init: { method?: string; body?: unknown } = {}) {
  return createApp({ auth: { keySet: () => keys.keySet } }).request(
    `https://nexus.example/api/v1/attachments${path}`,
    {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    },
    env,
  );
}

/** An image row, as the database functions return it. */
const record = (fields: Record<string, unknown> = {}) => ({
  id: IMAGE_ID,
  owner_id: USER_ID,
  conversation_id: null,
  storage_path: PATH,
  mime_type: 'image/png',
  size_bytes: 108,
  status: 'uploading',
  width: null,
  height: null,
  created_at: '2026-12-15T08:00:00.123456+00:00',
  ready_at: null,
  ...fields,
});

const bodyOf = (request: RecordedRequest | undefined): Record<string, unknown> =>
  JSON.parse(request?.body ?? 'null') as Record<string, unknown>;

const where = (requests: readonly RecordedRequest[]) =>
  requests.map((request) => `${request.method} ${request.url.pathname}`);

async function errorOf(response: Response) {
  return ErrorEnvelopeSchema.parse(await response.json()).error;
}

function expectSecretKey(request: RecordedRequest | undefined) {
  expect(request?.headers.get('apikey')).toBe('sb_secret_test');
  expect(request?.headers.get('authorization')).toBeNull();
}

describe('POST /api/v1/attachments', () => {
  it('starts a picture for the signed-in user, with a link to upload its file', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) => {
      if (request.url.href === rpc('create_attachment')) return json(record());
      if (request.url.href === SIGN_UPLOAD) return json({ url: UPLOAD_LINK });
      return unexpected(request);
    });

    const response = await call('', {
      method: 'POST',
      body: { mimeType: 'image/png', sizeBytes: 108 },
    });

    expect(response.status).toBe(201);
    expect(AttachmentStartSchema.parse(await response.json())).toEqual({
      id: IMAGE_ID,
      upload: { url: `${STORAGE}${UPLOAD_LINK}`, contentType: 'image/png' },
    });
    expect(where(requests)).toEqual([
      'POST /rest/v1/rpc/create_attachment',
      `POST /storage/v1/object/upload/sign/attachments/${PATH}`,
    ]);
    requests.forEach(expectSecretKey);
    // The owner comes from the verified token, and the path from the database.
    expect(bodyOf(requests[0])).toEqual({
      p_owner_id: USER_ID,
      p_mime_type: 'image/png',
      p_size_bytes: 108,
    });
  });

  it.each([
    ['a GIF', { mimeType: 'image/gif', sizeBytes: 10 }],
    ['an SVG', { mimeType: 'image/svg+xml', sizeBytes: 10 }],
    ['a file over 5 MB', { mimeType: 'image/jpeg', sizeBytes: 5 * 1024 * 1024 + 1 }],
    ['an empty file', { mimeType: 'image/jpeg', sizeBytes: 0 }],
    ['a name it would keep', { mimeType: 'image/png', sizeBytes: 10, filename: 'me.png' }],
  ])('refuses %s before anything is saved', async (_case, body) => {
    const requests = interceptFetch(unexpected);
    const response = await call('', { method: 'POST', body });
    expect(response.status).toBe(400);
    expect(requests).toEqual([]);
  });

  it.each([
    ['image_daily_limit_reached', 429, 'You can attach up to 40 pictures a day.'],
    ['image_unsent_limit_reached', 409, 'Up to 20 pictures can wait to be sent.'],
    ['image_storage_limit_reached', 409, 'Your pictures can take up to 100 MB.'],
    ['onboarding_required', 403, 'Finish setting up your account'],
  ])('explains %s', async (raised, status, message) => {
    interceptFetch((request) =>
      request.url.href === rpc('create_attachment')
        ? json({ code: 'P0001', message: raised, details: null, hint: null }, { status: 400 })
        : unexpected(request),
    );
    const response = await call('', {
      method: 'POST',
      body: { mimeType: 'image/png', sizeBytes: 108 },
    });
    expect(response.status).toBe(status);
    expect((await errorOf(response)).message).toContain(message);
  });
});

describe('POST /api/v1/attachments/{id}/complete', () => {
  const COMPLETE = `/${IMAGE_ID}/complete`;

  it('reads the picture that arrived, then makes it ready to send', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) => {
      if (request.url.href.startsWith(TABLE)) return json([record()]);
      if (request.url.href === INFO) return json({ size: 108, content_type: 'image/png' });
      if (request.url.href === OBJECT) return new Response(PNG, { status: 206 });
      if (request.url.href === rpc('finish_attachment')) {
        return json(record({ status: 'ready', width: 300, height: 7 }));
      }
      return unexpected(request);
    });

    const response = await call(COMPLETE, { method: 'POST' });

    expect(response.status).toBe(200);
    expect(MessageImageSchema.parse(await response.json())).toEqual({
      id: IMAGE_ID,
      mimeType: 'image/png',
      width: 300,
      height: 7,
    });
    const [read, info, head, finish] = requests;
    // The row as the user: Row Level Security shows only their own.
    expect(read?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(read?.url.searchParams.get('id')).toBe(`eq.${IMAGE_ID}`);
    expectSecretKey(info);
    expect(head?.headers.get('range')).toBe('bytes=0-131071');
    // The size and dimensions come from the file itself, never from the browser.
    expect(bodyOf(finish)).toEqual({
      p_owner_id: USER_ID,
      p_attachment_id: IMAGE_ID,
      p_size_bytes: 108,
      p_width: 300,
      p_height: 7,
    });
  });

  it('returns a ready picture as it is', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE)
        ? json([record({ status: 'ready', width: 300, height: 7 })])
        : unexpected(request),
    );
    const response = await call(COMPLETE, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(requests).toHaveLength(1);
  });

  it.each([
    ['another type', { size: 108, content_type: 'image/jpeg' }, PNG, 'type_mismatch'],
    ['over 5 MB', { size: 5 * 1024 * 1024 + 1, content_type: 'image/png' }, PNG, 'too_large'],
    ['bytes of another type', { size: 18, content_type: 'image/png' }, JPEG, 'type_mismatch'],
    [
      'bytes that are no picture',
      { size: 9, content_type: 'image/png' },
      new TextEncoder().encode('<svg></svg>'),
      'unreadable',
    ],
    ['too many pixels', { size: 108, content_type: 'image/png' }, WIDE_PNG, 'too_many_pixels'],
  ] as const)(
    'deletes a picture whose file has %s, with its file',
    async (_case, stored, bytes, problem) => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const requests = interceptFetch((request) => {
        if (request.url.href.startsWith(TABLE)) return json([record()]);
        if (request.url.href === INFO) return json(stored);
        if (request.url.href === OBJECT) return new Response(bytes, { status: 206 });
        if (request.url.href === rpc('delete_attachment')) return json(PATH);
        if (request.method === 'DELETE' && request.url.href === REMOVE) return json([]);
        return unexpected(request);
      });

      const response = await call(COMPLETE, { method: 'POST' });

      expect(response.status).toBe(400);
      expect((await errorOf(response)).message).toBe(IMAGE_PROBLEMS[problem]);
      expect(where(requests).slice(-2)).toEqual([
        'POST /rest/v1/rpc/delete_attachment',
        'DELETE /storage/v1/object/attachments',
      ]);
      expect(bodyOf(requests.at(-2))).toEqual({ p_owner_id: USER_ID, p_attachment_id: IMAGE_ID });
      expect(bodyOf(requests.at(-1))).toEqual({ prefixes: [PATH] });
    },
  );

  it('waits for a file that hasn’t arrived, keeping the picture', async () => {
    const requests = interceptFetch((request) => {
      if (request.url.href.startsWith(TABLE)) return json([record()]);
      if (request.url.href === INFO) {
        return json({ statusCode: '404', code: 'NoSuchKey' }, { status: 400 });
      }
      return unexpected(request);
    });
    const response = await call(COMPLETE, { method: 'POST' });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).message).toBe(IMAGE_NOT_ARRIVED);
    expect(requests).toHaveLength(2);
  });

  it('reports someone else’s picture, or one that is gone, as not found', async () => {
    const requests = interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([]) : unexpected(request),
    );
    const response = await call(COMPLETE, { method: 'POST' });
    expect(response.status).toBe(404);
    expect((await errorOf(response)).message).toBe(ATTACHMENT_NOT_FOUND);
    expect(requests).toHaveLength(1);
  });

  it('says file storage is unavailable when Storage fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    interceptFetch((request) => {
      if (request.url.href.startsWith(TABLE)) return json([record()]);
      if (request.url.href === INFO) return json({ message: 'down' }, { status: 503 });
      return unexpected(request);
    });
    const response = await call(COMPLETE, { method: 'POST' });
    expect(response.status).toBe(503);
    expect((await errorOf(response)).message).toBe(STORAGE_UNAVAILABLE);
  });
});

describe('GET /api/v1/attachments/{id}/file', () => {
  it('gives a link to a ready picture for a minute', async () => {
    const requests = interceptFetch((request) => {
      if (request.url.href.startsWith(TABLE)) {
        return json([record({ status: 'ready', width: 300, height: 7 })]);
      }
      if (request.url.href === SIGN) {
        return json({ signedURL: `/object/sign/attachments/${PATH}?token=t` });
      }
      return unexpected(request);
    });

    const response = await call(`/${IMAGE_ID}/file`);

    expect(response.status).toBe(200);
    expect(AttachmentFileSchema.parse(await response.json()).url).toBe(
      `${STORAGE}/object/sign/attachments/${PATH}?token=t`,
    );
    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expectSecretKey(requests[1]);
    expect(bodyOf(requests[1])).toEqual({ expiresIn: 60 });
  });

  it('reports a picture still uploading, or one whose file is gone, as not found', async () => {
    interceptFetch((request) =>
      request.url.href.startsWith(TABLE) ? json([record()]) : unexpected(request),
    );
    const uploading = await call(`/${IMAGE_ID}/file`);
    expect(uploading.status).toBe(404);
    expect((await errorOf(uploading)).message).toBe(IMAGE_NOT_READY);

    interceptFetch((request) => {
      if (request.url.href.startsWith(TABLE)) {
        return json([record({ status: 'ready', width: 300, height: 7 })]);
      }
      if (request.url.href === SIGN) {
        return json({ statusCode: '404', code: 'NoSuchKey' }, { status: 400 });
      }
      return unexpected(request);
    });
    const gone = await call(`/${IMAGE_ID}/file`);
    expect(gone.status).toBe(404);
    expect((await errorOf(gone)).message).toBe(ATTACHMENT_NOT_FOUND);
  });
});

describe('DELETE /api/v1/attachments/{id}', () => {
  it('deletes an unsent picture through the server, then its file', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const requests = interceptFetch((request) => {
      if (request.url.href === rpc('delete_attachment')) return json(PATH);
      if (request.method === 'DELETE' && request.url.href === REMOVE) return json([]);
      return unexpected(request);
    });
    const response = await call(`/${IMAGE_ID}`, { method: 'DELETE' });
    expect(response.status).toBe(204);
    requests.forEach(expectSecretKey);
    expect(bodyOf(requests[0])).toEqual({ p_owner_id: USER_ID, p_attachment_id: IMAGE_ID });
    expect(bodyOf(requests[1])).toEqual({ prefixes: [PATH] });
  });

  it('keeps a sent picture, and reports someone else’s as not found', async () => {
    interceptFetch((request) =>
      request.url.href === rpc('delete_attachment')
        ? json({ code: 'P0001', message: 'attachment_sent' }, { status: 400 })
        : unexpected(request),
    );
    const sent = await call(`/${IMAGE_ID}`, { method: 'DELETE' });
    expect(sent.status).toBe(409);
    expect((await errorOf(sent)).message).toBe(
      'This picture was sent, so it stays with its conversation.',
    );

    interceptFetch((request) =>
      request.url.href === rpc('delete_attachment')
        ? json({ code: 'P0002', message: 'attachment_not_found' }, { status: 404 })
        : unexpected(request),
    );
    const other = await call(`/${IMAGE_ID}`, { method: 'DELETE' });
    expect(other.status).toBe(404);
    expect((await errorOf(other)).message).toBe(ATTACHMENT_NOT_FOUND);
  });
});
