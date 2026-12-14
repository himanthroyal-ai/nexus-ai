import { MESSAGE_MAX_CHARS } from '@nexus/shared';

/** Adds what was heard to the end of the message being written, within its length limit. */
export function appendTranscript(draft: string, heard: string): string {
  const text = heard.trim();
  if (text === '') return draft;
  const before = draft.trimEnd();
  const joined = before === '' ? text : `${before} ${text}`;
  return joined.slice(0, MESSAGE_MAX_CHARS);
}

const FENCED_CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm;
const PUNCTUATED = /[.!?:;,…]$/;

/**
 * An answer's Markdown as words to read aloud: code blocks, links' addresses, citation marks
 * and formatting are left out, and each line ends as a sentence so list items aren't run
 * together.
 */
export function speakableText(markdown: string): string {
  const text = markdown
    .replace(/\r\n?/g, '\n')
    .replace(FENCED_CODE, '\nCode block left out.\n')
    .replace(/<[^>\n]+>/g, ' ')
    // Pictures say their description; links say their words, not their address.
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    .replace(/\bhttps?:\/\/[^\s)]+/g, 'a link')
    // Citation marks: [1], [2, 3].
    .replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, '')
    .replace(/`([^`\n]+)`/g, '$1');

  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    // A table's rule row, or a horizontal rule, says nothing.
    if (/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(raw) || /^\s*([*_-])(\s*\1){2,}\s*$/.test(raw)) {
      continue;
    }
    const line = raw
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?)+/, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '')
      .replace(/\s*\|\s*/g, ', ')
      .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, '$2')
      .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?![\w*])/g, '$1$2')
      .replace(/^[\s,]+|[\s,]+$/g, '')
      .replace(/\s+/g, ' ');
    if (line !== '') lines.push(PUNCTUATED.test(line) ? line : `${line}.`);
  }
  return lines.join(' ');
}

/**
 * Text cut into pieces short enough for the browser's voice: Chrome stops reading a long
 * utterance partway. Sentences stay whole when they fit.
 */
export function speechChunks(text: string, max = 220): string[] {
  const chunks: string[] = [];
  let current = '';
  const push = (piece: string) => {
    if (current === '') current = piece;
    else if (current.length + 1 + piece.length <= max) current = `${current} ${piece}`;
    else {
      chunks.push(current);
      current = piece;
    }
  };
  for (const sentence of text.split(/(?<=[.!?…])\s+/)) {
    if (sentence.length <= max) {
      push(sentence);
      continue;
    }
    // A long sentence is cut between words.
    let rest = sentence;
    while (rest.length > max) {
      const at = rest.lastIndexOf(' ', max);
      const cut = at > max / 2 ? at : max;
      push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    if (rest !== '') push(rest);
  }
  if (current !== '') chunks.push(current);
  return chunks;
}
