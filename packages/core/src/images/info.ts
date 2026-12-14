/**
 * What an image file is, read from its own bytes: its type and its size in pixels. The server
 * reads each attached image this way, and trusts neither the name nor the type the browser
 * gave it (SECURITY §11): a file that isn't a whole PNG, JPEG or WebP header is refused.
 */

import type { ImageMimeType } from '../chat-model';

export interface ImageInfo {
  readonly mimeType: ImageMimeType;
  readonly width: number;
  readonly height: number;
}

/**
 * How much of a file imageInfo needs. A PNG's or WebP's size comes in its first 30 bytes; a
 * JPEG's in its frame header, after any metadata segments: the browser saves none, but a photo
 * straight from a camera may carry 64 KB of them.
 */
export const IMAGE_INFO_BYTES = 128 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The type and size of the image these bytes begin, or undefined when they begin none. */
export function imageInfo(bytes: Uint8Array): ImageInfo | undefined {
  const found = png(bytes) ?? jpeg(bytes) ?? webp(bytes);
  return found && found.width > 0 && found.height > 0 ? found : undefined;
}

function png(bytes: Uint8Array): ImageInfo | undefined {
  // The signature, then the IHDR chunk first: its length (13), its name, width and height.
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return undefined;
  if (bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return undefined;
  return { mimeType: 'image/png', width: uint32(bytes, 16), height: uint32(bytes, 20) };
}

/** Frame headers: SOF0–SOF15, less DHT (C4), JPG (C8) and DAC (CC), which share the range. */
function isFrameHeader(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpeg(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    // Fill bytes, then markers that stand alone: TEM and RST0–RST7.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // The image data starts, or the image ends, before any frame header: not an image.
    if (marker === 0xda || marker === 0xd9) return undefined;
    const length = uint16(bytes, at + 2);
    if (length < 2) return undefined;
    if (isFrameHeader(marker)) {
      // Length, precision, then height and width.
      if (at + 9 > bytes.length) return undefined;
      return {
        mimeType: 'image/jpeg',
        width: uint16(bytes, at + 7),
        height: uint16(bytes, at + 5),
      };
    }
    at += 2 + length;
  }
  return undefined;
}

function webp(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') {
    return undefined;
  }
  const chunk = ascii(bytes, 12, 4);
  if (chunk === 'VP8 ') {
    // A lossy frame: its start code, then 14-bit width and height (the top 2 bits scale).
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return {
      mimeType: 'image/webp',
      width: uint16le(bytes, 26) & 0x3fff,
      height: uint16le(bytes, 28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    // A lossless frame: its signature, then width and height less one, 14 bits each.
    if (bytes[20] !== 0x2f) return undefined;
    const bits =
      (bytes[21] ?? 0) |
      ((bytes[22] ?? 0) << 8) |
      ((bytes[23] ?? 0) << 16) |
      ((bytes[24] ?? 0) << 24);
    return {
      mimeType: 'image/webp',
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    };
  }
  if (chunk === 'VP8X') {
    // The extended format: the canvas's width and height less one, 24 bits each.
    return {
      mimeType: 'image/webp',
      width: uint24le(bytes, 24) + 1,
      height: uint24le(bytes, 27) + 1,
    };
  }
  return undefined;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

function uint16(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

function uint32(bytes: Uint8Array, at: number): number {
  return ((uint16(bytes, at) << 16) | uint16(bytes, at + 2)) >>> 0;
}

function uint16le(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function uint24le(bytes: Uint8Array, at: number): number {
  return uint16le(bytes, at) | ((bytes[at + 2] ?? 0) << 16);
}
