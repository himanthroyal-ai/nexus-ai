import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { userDb } from '../src/db/user-db';
import type { ThreadRow } from '../src/db/turn-repo';
import { loadPromptImages, toBase64 } from '../src/turn/images';
import { interceptFetch, json, unexpected } from './helpers/auth';

/** A real 300×7 PNG. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAASwAAAAHCAIAAAA9A+djAAAAM0lEQVR4nO3VMREAMAwDsbRAwh9KYRXGLxIB' +
  'T38+b3eAzg23ARFCzxNCTIQQEyHERAjT+sq9ARIxt/wsAAAAAElFTkSuQmCC';
const PNG = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0));

const image = (id: string) => ({ id, mime_type: 'image/png', width: 300, height: 7 });
const message = (id: string, images: string[]): ThreadRow => ({
  id,
  parent_id: null,
  role: 'user',
  content: 'Look',
  status: 'complete',
  images: images.map(image),
});
const row = (id: string) => ({
  id,
  storage_path: `owner/${id}/image.png`,
  mime_type: 'image/png',
  size_bytes: PNG.length,
});

describe('loadPromptImages', () => {
  it('reads the pictures the prompt shows, leaving out any it can’t read as they claim', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/attachments'
        ? json([row('ok'), row('jpeg'), row('gone'), row('broken')])
        : unexpected(request),
    );
    const files = {
      readStart: vi.fn((path: string, length: number) => {
        expect(length).toBe(PNG.length);
        if (path.includes('/ok/')) return Promise.resolve(PNG);
        if (path.includes('/jpeg/')) return Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff]));
        if (path.includes('/gone/')) return Promise.resolve(null);
        return Promise.reject(new Error('Storage error 500'));
      }),
    };
    // The oldest message's picture has no room: four newer ones fill the prompt.
    const thread = [
      message('u0', ['old']),
      message('u1', ['ok', 'jpeg']),
      message('u2', ['gone', 'broken']),
    ];

    const images = await loadPromptImages(userDb(env, 'user-token'), files, thread, 'trace');

    expect([...images.keys()]).toEqual(['ok']);
    expect(images.get('ok')).toEqual({ mimeType: 'image/png', data: PNG_BASE64 });
    expect(requests[0]?.url.searchParams.get('id')).toBe('in.(gone,broken,ok,jpeg)');
    expect(requests[0]?.url.searchParams.get('status')).toBe('eq.ready');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer user-token');
    expect(warn.mock.calls.map((call) => JSON.stringify(call[0]))).toContainEqual(
      expect.stringContaining('images_missing'),
    );
  });

  it('asks for nothing when the prompt shows no pictures, and fails no turn', async () => {
    const requests = interceptFetch(unexpected);
    const files = { readStart: vi.fn() };
    const none = await loadPromptImages(userDb(env, 't'), files, [message('u', [])], 'trace');
    expect(none.size).toBe(0);
    expect(requests).toEqual([]);

    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    interceptFetch(() => json({ message: 'down' }, { status: 503 }));
    const failed = await loadPromptImages(userDb(env, 't'), files, [message('u', ['a'])], 'x');
    expect(failed.size).toBe(0);
    expect(files.readStart).not.toHaveBeenCalled();
  });
});

describe('toBase64', () => {
  it('encodes files larger than one piece', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256);
    expect(Uint8Array.from(atob(toBase64(bytes)), (c) => c.charCodeAt(0))).toEqual(bytes);
    expect(toBase64(new Uint8Array())).toBe('');
  });
});
