import { DocumentProblemError } from '@nexus/core';

/** Text with more control characters than this share is a binary file with a text name. */
const MAX_CONTROL_SHARE = 0.01;

/** The encoding a byte order mark names, if the file starts with one. */
function markedEncoding(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

/**
 * Control characters other than tab, line breaks and form feed; C1 controls, which Windows-1252
 * gives for its five unused bytes; and the replacement character, which marks broken UTF-16.
 */
function isControl(code: number): boolean {
  if (code < 0x20) return code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d;
  return (code >= 0x7f && code <= 0x9f) || code === 0xfffd;
}

function controlShare(text: string): number {
  let controls = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (isControl(text.charCodeAt(index))) controls += 1;
  }
  return text.length === 0 ? 0 : controls / text.length;
}

/**
 * A text file's characters. A byte order mark says UTF-8 or UTF-16; without one, the file is
 * UTF-8 when every byte sequence is valid UTF-8, and Windows-1252 (what older Windows tools
 * write, a superset of Latin-1) when not. A file that decodes to many control characters is
 * binary and refused.
 */
export function decodeText(bytes: Uint8Array): string {
  const marked = markedEncoding(bytes);
  let text: string;
  if (marked) {
    text = new TextDecoder(marked).decode(bytes);
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }
  if (controlShare(text) > MAX_CONTROL_SHARE) throw new DocumentProblemError('not_text');
  return text;
}
