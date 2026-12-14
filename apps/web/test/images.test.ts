import { IMAGE_LIMITS, IMAGE_PROBLEMS, type MessageImage } from '@nexus/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { UploadFailedError } from '@/lib/documents/upload';
import { attachFailureMessage, attachPicture, type AttachDependencies } from '@/lib/images/attach';
import {
  fitWithin,
  hasTransparency,
  isPicture,
  preparePicture,
  PictureProblemError,
  type PrepareDependencies,
} from '@/lib/images/prepare';

/** A picked file: only its type, size and name are read before the fake decoder. */
const picked = (type: string, size = 1_000, name = 'photo'): File =>
  ({ type, size, name }) as unknown as File;

interface FakeCanvasOptions {
  /** Every pixel's alpha. */
  readonly alpha?: number;
  /** Bytes each saved type comes to. */
  readonly sizes?: Partial<Record<string, number>>;
  /** Types the browser can't save: it saves a PNG instead. */
  readonly unsaved?: readonly string[];
  readonly noContext?: boolean;
}

function fakes(width: number, height: number, options: FakeCanvasOptions = {}) {
  const close = vi.fn();
  const drawn: { width: number; height: number }[] = [];
  const saved: string[] = [];
  const deps: PrepareDependencies = {
    decode: () => Promise.resolve({ width, height, close } as unknown as ImageBitmap),
    canvas: (w, h) =>
      ({
        width: w,
        height: h,
        getContext: () =>
          options.noContext
            ? null
            : {
                imageSmoothingQuality: 'low',
                drawImage: (_bitmap: unknown, _x: number, _y: number, dw: number, dh: number) => {
                  drawn.push({ width: dw, height: dh });
                },
                getImageData: (_x: number, _y: number, w2: number, h2: number) => ({
                  data: new Uint8ClampedArray(w2 * h2 * 4).fill(options.alpha ?? 255),
                }),
              },
        convertToBlob: ({ type }: { type: string }) => {
          saved.push(type);
          const actual = options.unsaved?.includes(type) ? 'image/png' : type;
          return Promise.resolve(
            new Blob([new Uint8Array(options.sizes?.[type] ?? 100)], { type: actual }),
          );
        },
      }) as unknown as OffscreenCanvas,
  };
  return { deps, close, drawn, saved };
}

describe('preparing a picture', () => {
  it('shrinks to fit the longer side, keeping the shape', () => {
    expect(fitWithin(4_000, 3_000)).toEqual({ width: 1_280, height: 960 });
    expect(fitWithin(900, 3_600)).toEqual({ width: 320, height: 1_280 });
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
    // A sliver never shrinks to nothing.
    expect(fitWithin(10_000, 2)).toEqual({ width: 1_280, height: 1 });
  });

  it('finds see-through pixels', () => {
    expect(hasTransparency(new Uint8ClampedArray([0, 0, 0, 255, 9, 9, 9, 255]))).toBe(false);
    expect(hasTransparency(new Uint8ClampedArray([0, 0, 0, 255, 9, 9, 9, 254]))).toBe(true);
  });

  it('knows pictures from documents', () => {
    expect(isPicture({ type: 'image/png' })).toBe(true);
    expect(isPicture({ type: 'IMAGE/JPEG' })).toBe(true);
    expect(isPicture({ type: 'image/gif' })).toBe(true);
    expect(isPicture({ type: 'application/pdf' })).toBe(false);
    expect(isPicture({ type: 'image/svg+xml' })).toBe(false);
    expect(isPicture({ type: '' })).toBe(false);
  });

  it('saves a photo again as a JPEG, shrunk, and lets go of the decoded picture', async () => {
    const { deps, close, drawn, saved } = fakes(4_000, 3_000);
    const prepared = await preparePicture(picked('image/jpeg'), deps);
    expect(prepared).toMatchObject({ mimeType: 'image/jpeg', width: 1_280, height: 960 });
    expect(prepared.blob.type).toBe('image/jpeg');
    expect(drawn).toEqual([{ width: 1_280, height: 960 }]);
    expect(saved).toEqual(['image/jpeg']);
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps see-through parts: PNG, or WebP when the PNG is too large', async () => {
    const clear = fakes(300, 7, { alpha: 0 });
    expect(await preparePicture(picked('image/png'), clear.deps)).toMatchObject({
      mimeType: 'image/png',
      width: 300,
      height: 7,
    });

    const large = fakes(1_000, 1_000, {
      alpha: 10,
      sizes: { 'image/png': IMAGE_LIMITS.maxFileBytes + 1 },
    });
    expect((await preparePicture(picked('image/webp'), large.deps)).mimeType).toBe('image/webp');
    expect(large.saved).toEqual(['image/png', 'image/webp']);

    // A PNG with no see-through pixels is a photo: JPEG.
    const opaque = fakes(50, 50);
    expect((await preparePicture(picked('image/png'), opaque.deps)).mimeType).toBe('image/jpeg');
  });

  it('refuses what it can’t attach, each with its reason', async () => {
    const problem = async (file: File, deps: Partial<PrepareDependencies>) => {
      const error = await preparePicture(file, deps).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(PictureProblemError);
      return (error as PictureProblemError).problem;
    };
    const { deps } = fakes(10, 10);
    expect(await problem(picked('image/svg+xml'), deps)).toBe('unsupported_type');
    expect(await problem(picked('image/png', IMAGE_LIMITS.maxPickedBytes + 1), deps)).toBe(
      'too_large_picked',
    );
    expect(
      await problem(picked('image/png'), { ...deps, decode: () => Promise.reject(new Error('x')) }),
    ).toBe('unreadable');

    const noContext = fakes(10, 10, { noContext: true });
    expect(await problem(picked('image/png'), noContext.deps)).toBe('unreadable');
    expect(noContext.close).toHaveBeenCalledOnce();

    // A browser that can't save WebP, and a PNG too large: nothing fits.
    const stuck = fakes(1_000, 1_000, {
      alpha: 0,
      sizes: { 'image/png': IMAGE_LIMITS.maxFileBytes + 1 },
      unsaved: ['image/webp'],
    });
    expect(await problem(picked('image/png'), stuck.deps)).toBe('too_large');
    expect(stuck.close).toHaveBeenCalledOnce();

    expect(new PictureProblemError('too_many').message).toBe(IMAGE_PROBLEMS.too_many);
  });
});

const IMAGE: MessageImage = {
  id: '00000000-0000-4000-8000-0000000000a1',
  mimeType: 'image/jpeg',
  width: 640,
  height: 480,
};

function attachFakes(overrides: Partial<AttachDependencies> = {}) {
  const blob = new Blob([new Uint8Array(400)], { type: 'image/jpeg' });
  const deps = {
    prepare: vi.fn<AttachDependencies['prepare']>(() =>
      Promise.resolve({ blob, mimeType: 'image/jpeg', width: 640, height: 480 }),
    ),
    start: vi.fn<AttachDependencies['start']>(() =>
      Promise.resolve({
        id: IMAGE.id,
        upload: { url: 'https://storage.test/upload', contentType: 'image/jpeg' },
      }),
    ),
    upload: vi.fn<AttachDependencies['upload']>((_url, _file, _type, options) => {
      options.onProgress(100);
      options.onProgress(400);
      return Promise.resolve();
    }),
    complete: vi.fn<AttachDependencies['complete']>(() => Promise.resolve(IMAGE)),
    remove: vi.fn<AttachDependencies['remove']>(() => Promise.resolve()),
    ...overrides,
  };
  return { deps, blob };
}

describe('attaching a picture', () => {
  it('prepares, starts, uploads and completes it, reporting progress', async () => {
    const { deps, blob } = attachFakes();
    const progress: number[] = [];
    const attached = await attachPicture(picked('image/png'), {
      dependencies: deps,
      onProgress: (fraction) => progress.push(fraction),
    });
    expect(attached).toEqual({ image: IMAGE, file: blob });
    expect(deps.start).toHaveBeenCalledWith(
      { mimeType: 'image/jpeg', sizeBytes: 400 },
      expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
    );
    expect(vi.mocked(deps.upload).mock.calls[0]?.slice(0, 3)).toEqual([
      'https://storage.test/upload',
      blob,
      'image/jpeg',
    ]);
    expect(progress).toEqual([0.25, 1]);
    expect(deps.complete).toHaveBeenCalledWith(IMAGE.id, expect.anything());
    expect(deps.remove).not.toHaveBeenCalled();
  });

  it('deletes a picture started but not finished, unless the server already did', async () => {
    const failed = attachFakes({ upload: () => Promise.reject(new UploadFailedError(503)) });
    await expect(attachPicture(picked('image/png'), { dependencies: failed.deps })).rejects.toThrow(
      UploadFailedError,
    );
    expect(failed.deps.remove).toHaveBeenCalledWith(IMAGE.id);

    const refused = attachFakes({
      complete: () => Promise.reject(new ApiError(400, null, IMAGE_PROBLEMS.type_mismatch)),
    });
    await expect(
      attachPicture(picked('image/png'), { dependencies: refused.deps }),
    ).rejects.toThrow(IMAGE_PROBLEMS.type_mismatch);
    expect(refused.deps.remove).not.toHaveBeenCalled();
  });

  it('starts nothing for a picture it can’t prepare, or one cancelled meanwhile', async () => {
    const bad = attachFakes({
      prepare: () => Promise.reject(new PictureProblemError('unreadable')),
    });
    await expect(attachPicture(picked('image/png'), { dependencies: bad.deps })).rejects.toThrow(
      IMAGE_PROBLEMS.unreadable,
    );
    expect(bad.deps.start).not.toHaveBeenCalled();

    const controller = new AbortController();
    const cancelled = attachFakes({
      prepare: (file) => {
        controller.abort();
        return attachFakes().deps.prepare(file);
      },
    });
    await expect(
      attachPicture(picked('image/png'), {
        dependencies: cancelled.deps,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(cancelled.deps.start).not.toHaveBeenCalled();
  });

  it('says what went wrong in words a person can act on', () => {
    expect(attachFailureMessage(new PictureProblemError('too_large'))).toBe(
      IMAGE_PROBLEMS.too_large,
    );
    expect(attachFailureMessage(new ApiError(429, null, 'You can attach 40 pictures a day.'))).toBe(
      'You can attach 40 pictures a day.',
    );
    expect(attachFailureMessage(new UploadFailedError(0))).toMatch(/connection/);
    expect(attachFailureMessage(new Error('boom'))).toBe(
      'The picture couldn’t be attached. Try again.',
    );
  });
});
