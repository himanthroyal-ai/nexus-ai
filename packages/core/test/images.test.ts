import { describe, expect, it } from 'vitest';
import {
  buildContext,
  estimateMessageTokens,
  IMAGE_TOKENS,
  imageInfo,
  imagesNotShown,
  MAX_PROMPT_IMAGES,
  messageFits,
  runMessagesTokens,
  shownImageIds,
  type ChatImage,
} from '../src';

// Real files, as Pillow saved them: a 300×7 PNG; WebP files of each kind: lossy 333×44,
// lossless 4000×9, and extended (with transparency) 5×3000.
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAASwAAAAHCAIAAAA9A+djAAAAM0lEQVR4nO3VMREAMAwDsbRAwh9KYRXGLxIB' +
  'T38+b3eAzg23ARFCzxNCTIQQEyHERAjT+sq9ARIxt/wsAAAAAElFTkSuQmCC';
const WEBP_LOSSY =
  'UklGRlIAAABXRUJQVlA4IEYAAABwBgCdASpNASwAPtFosFMoJiSioIgBABoJaW7hdJAAT22IvEFRz2xF4gqO' +
  'e2IvEFRz2xF4gqOe2IvEAgAA/v7QUAAAAAAA';
const WEBP_LOSSLESS = 'UklGRioAAABXRUJQVlA4TB0AAAAvnw8CAAdQgVQIIAAKmv7HEBIk/H9vMqL/af+bAAA=';
const WEBP_EXTENDED =
  'UklGRi4BAABXRUJQVlA4WAoAAAAQAAAABAAAtwsAQUxQSBAAAAABB1DAiAgAKNL//xLR/9B2VlA4IPgAAADw' +
  'DQCdASoFALgLPtFosVMoJiSioCgBABoJaW7hdrC/A8gAnsB/z5l/YeYy1hfWpRaN2LNQID/nzL+w8xlrC+tS' +
  'i0bsWagQH/PmX9h5jLWF9LteLk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snCgA/v9wPf//' +
  'Qk//4mz/+k2fCK97looGCF/Z5sgzG/arvclwv7PNkGY37Vd7kuF/Z5sgzG/arvclwv7PNkGY37Vd7kuF/Z5s' +
  'gzG/X2xDCmXqMxlScMT9fbEMKZeozGVJwxP19sQwpl6jMZUnDE/X2xDCmXqMxlScMT9fbEMKYIAAAA==';

const bytes = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** A JPEG segment: its marker, then its length (which counts itself) and its data. */
function segment(marker: number, data: readonly number[]): number[] {
  const length = data.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...data];
}

/** A frame header for an image of this size: precision 8, then height and width. */
function frame(marker: number, width: number, height: number): number[] {
  return segment(marker, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3]);
}

const jpeg = (...parts: number[][]): Uint8Array =>
  new Uint8Array([0xff, 0xd8, ...parts.flat(), 0xff, 0xda, 0, 2, 0xff, 0xd9]);
const APP0 = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
/** Tables that share the frame headers' range: Huffman (C4) and arithmetic coding (CC). */
const TABLES = [...segment(0xc4, [0, 1, 2]), ...segment(0xcc, [0, 1])];

describe('reading an image file', () => {
  it('reads the type and size of a PNG, a JPEG and each kind of WebP', () => {
    expect(imageInfo(bytes(PNG))).toEqual({ mimeType: 'image/png', width: 300, height: 7 });
    expect(imageInfo(jpeg(APP0, frame(0xc0, 321, 123)))).toEqual({
      mimeType: 'image/jpeg',
      width: 321,
      height: 123,
    });
    expect(imageInfo(bytes(WEBP_LOSSY))).toEqual({
      mimeType: 'image/webp',
      width: 333,
      height: 44,
    });
    expect(imageInfo(bytes(WEBP_LOSSLESS))).toEqual({
      mimeType: 'image/webp',
      width: 4000,
      height: 9,
    });
    expect(imageInfo(bytes(WEBP_EXTENDED))).toEqual({
      mimeType: 'image/webp',
      width: 5,
      height: 3000,
    });
  });

  it('finds a JPEG frame past metadata, tables, fill bytes and restart markers', () => {
    const exif = segment(
      0xe1,
      Array.from({ length: 60_000 }, (_, i) => i % 256),
    );
    expect(
      imageInfo(jpeg(APP0, exif, TABLES, [0xff, 0xff, 0xff, 0xd3], frame(0xc2, 2048, 1536))),
    ).toEqual({ mimeType: 'image/jpeg', width: 2048, height: 1536 });
    // Every frame header kind: baseline, progressive, lossless, arithmetic…
    for (const marker of [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc9, 0xcb, 0xcd, 0xcf]) {
      expect(imageInfo(jpeg(frame(marker, 64, 48)))?.width).toBe(64);
    }
  });

  it('refuses bytes that only start like an image', () => {
    const png = bytes(PNG);
    const cases: [string, Uint8Array][] = [
      ['nothing', new Uint8Array()],
      ['text', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
      ['a GIF', new TextEncoder().encode('GIF89a\u0001\u0000\u0001\u0000')],
      ['a PNG signature alone', png.slice(0, 8)],
      ['a PNG without IHDR first', Uint8Array.from([...png.slice(0, 12), 0x49, 0x44, 0x41, 0x54])],
      ['a PNG cut inside IHDR', png.slice(0, 20)],
      ['a JPEG with no frame header', jpeg(APP0, TABLES)],
      ['a JPEG cut in its frame header', jpeg(APP0).slice(0, -6)],
      ['a JPEG cut mid-segment', jpeg(APP0, frame(0xc0, 9, 9)).slice(0, 12)],
      ['a JPEG whose segment has no length', jpeg(segment(0xe0, []).slice(0, 2), [0, 0])],
      ['a JPEG with junk between segments', jpeg(APP0, [0x00], frame(0xc0, 9, 9))],
      ['a JPEG frame of width 0', jpeg(frame(0xc0, 0, 9))],
      ['a RIFF that is not WebP', Uint8Array.from([...bytes(WEBP_LOSSY)].fill(0x41, 8, 12))],
      ['a lossy WebP without its start code', bytes(WEBP_LOSSY).fill(0, 23, 26)],
      ['a lossless WebP without its signature', bytes(WEBP_LOSSLESS).fill(0, 20, 21)],
      ['a WebP of an unknown kind', bytes(WEBP_LOSSY).fill(0x41, 12, 16)],
      ['a WebP cut short', bytes(WEBP_LOSSY).slice(0, 29)],
    ];
    for (const [name, file] of cases) {
      expect(imageInfo(file), name).toBeUndefined();
    }
  });
});

describe('images in a prompt', () => {
  const image = (id: string) => ({ id });
  const ids = (set: ReadonlySet<string>) => [...set].sort();

  it('shows the message’s own images, then earlier ones newest first while they all fit', () => {
    expect(
      ids(
        shownImageIds([
          { images: [image('old')] },
          { images: [] },
          { images: [image('a'), image('b')] },
          { images: [] },
          { images: [image('c')] },
        ]),
      ),
    ).toEqual(['a', 'b', 'c', 'old']);
    expect(MAX_PROMPT_IMAGES).toBe(4);
  });

  it('shows all of a message’s images or none, and nothing older than one left out', () => {
    expect(
      ids(
        shownImageIds([
          { images: [image('oldest')] },
          { images: [image('a'), image('b'), image('c')] },
          { images: [image('d'), image('e')] },
          { images: [] },
        ]),
      ),
    ).toEqual(['d', 'e']);
    expect(
      ids(shownImageIds([{ images: ['a', 'b', 'c', 'd'].map(image) }, { images: [] }])),
    ).toEqual(['a', 'b', 'c', 'd']);
    expect(shownImageIds([]).size).toBe(0);
  });

  it('names images the prompt doesn’t show', () => {
    expect(imagesNotShown(1)).toBe(
      '[The user attached an image here, which this prompt does not show.]',
    );
    expect(imagesNotShown(3)).toBe(
      '[The user attached 3 images here, which this prompt does not show.]',
    );
  });

  const photo: ChatImage = { mimeType: 'image/jpeg', data: 'AAAA' };
  const limits = { contextTokens: 8_000, outputTokens: 1_000 };

  it('counts each image’s tokens', () => {
    const text = estimateMessageTokens({ content: 'What is this?' });
    expect(estimateMessageTokens({ content: 'What is this?', images: [photo, photo] })).toBe(
      text + 2 * IMAGE_TOKENS,
    );
    expect(runMessagesTokens([{ role: 'user', content: 'What is this?', images: [photo] }])).toBe(
      runMessagesTokens([{ role: 'user', content: 'What is this?' }]) + IMAGE_TOKENS,
    );
  });

  it('sends the message with its images, and leaves out history that no longer fits', () => {
    const history = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: 'word '.repeat(400),
    }));
    const plain = buildContext({ limits, system: 'Rules.', history, message: 'And this?' });
    const shown = buildContext({
      limits,
      system: 'Rules.',
      history,
      message: 'And this?',
      images: [photo, photo],
    });
    expect(shown.messages.at(-1)).toEqual({
      role: 'user',
      content: 'And this?',
      images: [photo, photo],
    });
    expect(plain.messages.at(-1)).toEqual({ role: 'user', content: 'And this?' });
    expect(shown.promptTokens).toBeGreaterThan(plain.promptTokens);
    expect(plain.omitted).toBe(0);
    expect(shown.omitted).toBeGreaterThan(0);
    expect(
      buildContext({ limits, system: 'Rules.', history: [], message: 'Hi', images: [] })
        .messages[1],
    ).toEqual({ role: 'user', content: 'Hi' });
  });

  it('refuses a message whose images leave no room', () => {
    expect(messageFits(limits, 'Rules.', 'What is this?', 4)).toBe(true);
    expect(messageFits(limits, 'Rules.', 'What is this?', 5)).toBe(false);
    expect(messageFits(limits, 'Rules.', 'What is this?')).toBe(true);
  });
});
