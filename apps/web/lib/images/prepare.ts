import { IMAGE_LIMITS, IMAGE_PROBLEMS, type ImageMimeType, type ImageProblem } from '@nexus/shared';

/**
 * Pictures attached to a message are shrunk and saved again in the browser before they are
 * uploaded (SECURITY §11). Drawing a picture onto a canvas and saving that keeps only its
 * pixels: its location, camera and other details stay behind. A smaller picture uploads faster
 * and costs a model less to look at.
 */

/** Types a person may pick: what browsers can draw. Each is saved again as PNG or JPEG. */
export const PICKABLE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
] as const;

/** For the file picker, beside the document extensions. */
export const PICTURE_ACCEPT = PICKABLE_TYPES.join(',');

/** Whether a picked file is a picture to attach (rather than a document to add). */
export function isPicture(file: Pick<File, 'type'>): boolean {
  return (PICKABLE_TYPES as readonly string[]).includes(file.type.toLowerCase());
}

/** A picture can't be attached: the problem says why, in IMAGE_PROBLEMS. */
export class PictureProblemError extends Error {
  readonly problem: ImageProblem;

  constructor(problem: ImageProblem) {
    super(IMAGE_PROBLEMS[problem]);
    this.name = 'PictureProblemError';
    this.problem = problem;
  }
}

/** The size to draw a picture at: as it is, or shrunk to fit `maxSide`, keeping its shape. */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number = IMAGE_LIMITS.browserMaxSide,
): { readonly width: number; readonly height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Whether any pixel is see-through: RGBA data, every fourth byte the alpha. */
export function hasTransparency(rgba: Uint8ClampedArray): boolean {
  for (let index = 3; index < rgba.length; index += 4) {
    if ((rgba[index] ?? 255) < 255) return true;
  }
  return false;
}

/** JPEG's quality: small files that still read well. */
const JPEG_QUALITY = 0.85;

export interface PreparedPicture {
  readonly blob: Blob;
  readonly mimeType: ImageMimeType;
  readonly width: number;
  readonly height: number;
}

/** What preparing uses, replaced in tests. */
export interface PrepareDependencies {
  /** Decodes the picture, turned the way its camera saw it. */
  readonly decode: (file: Blob) => Promise<ImageBitmap>;
  readonly canvas: (width: number, height: number) => OffscreenCanvas | HTMLCanvasElement;
}

const DEFAULTS: PrepareDependencies = {
  decode: (file) => createImageBitmap(file, { imageOrientation: 'from-image' }),
  canvas: (width, height) => {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
};

type Context2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** A canvas's 2D context: each kind of canvas has its own. */
function context2d(canvas: OffscreenCanvas | HTMLCanvasElement): Context2D | null {
  if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
    return canvas.getContext('2d');
  }
  return (canvas as OffscreenCanvas).getContext('2d');
}

function encode(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  type: ImageMimeType,
  quality?: number,
): Promise<Blob | null> {
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob({ type, ...(quality === undefined ? {} : { quality }) });
  }
  return new Promise((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });
}

/**
 * Shrinks a picked picture to at most IMAGE_LIMITS.browserMaxSide pixels on its longer side and
 * saves it again: as JPEG, or as PNG when it has see-through parts (WebP if that PNG is too
 * large). Rejects with a PictureProblemError when it can't be attached.
 */
export async function preparePicture(
  file: File,
  dependencies: Partial<PrepareDependencies> = {},
): Promise<PreparedPicture> {
  const deps: PrepareDependencies = { ...DEFAULTS, ...dependencies };
  if (!isPicture(file)) throw new PictureProblemError('unsupported_type');
  if (file.size > IMAGE_LIMITS.maxPickedBytes) throw new PictureProblemError('too_large_picked');

  let bitmap: ImageBitmap;
  try {
    bitmap = await deps.decode(file);
  } catch {
    throw new PictureProblemError('unreadable');
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = deps.canvas(width, height);
    const context = context2d(canvas);
    if (!context) throw new PictureProblemError('unreadable');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    // A JPEG has no see-through parts; other types are looked at.
    const clear =
      file.type !== 'image/jpeg' && hasTransparency(context.getImageData(0, 0, width, height).data);
    const tries: [ImageMimeType, number | undefined][] = clear
      ? [
          ['image/png', undefined],
          ['image/webp', JPEG_QUALITY],
        ]
      : [['image/jpeg', JPEG_QUALITY]];
    for (const [type, quality] of tries) {
      const blob = await encode(canvas, type, quality);
      // A browser that can't save this type saves a PNG instead: that is no use for WebP.
      if (blob?.type === type && blob.size <= IMAGE_LIMITS.maxFileBytes) {
        return { blob, mimeType: type, width, height };
      }
    }
    throw new PictureProblemError('too_large');
  } finally {
    bitmap.close();
  }
}
