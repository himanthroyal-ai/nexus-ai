/**
 * Token estimates without a tokenizer: none is small enough to ship to a Worker (ARCHITECTURE
 * §8). The estimate leans high on purpose. Too low, and a provider refuses the request; too
 * high, and only a little older history is left out. Calibration against provider-reported
 * usage comes in a later phase.
 *
 * The text is split into runs (words, numbers, punctuation, whitespace), and each run costs
 * what modern tokenizers (o200k and similar) roughly charge for it.
 */

import { codePointCount } from './text';

const RUNS =
  /(\p{L}[\p{L}\p{M}]*)|(\p{N}+)|(\s+)|(\p{Extended_Pictographic}+)|([\p{P}\p{S}]+)|(.)/gsu;

/** Scripts where one token covers about one character. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Scripts where a token covers only one or two characters. */
const DENSE =
  /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Tibetan}\p{Script=Ethiopic}]/u;

const ASCII_WORD = /^[A-Za-z]+$/;

/** What one message costs beyond its text: its role and separators. */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/** What every request costs beyond its messages, e.g. the provider's own system preamble. */
export const REQUEST_OVERHEAD_TOKENS = 64;

/** The estimated number of tokens in `text`. */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const [, word, number, space, pictographs, symbols, other] of text.matchAll(RUNS)) {
    if (word !== undefined) tokens += wordTokens(word);
    else if (number !== undefined) tokens += Math.ceil(number.length / 3);
    else if (space !== undefined) tokens += spaceTokens(space);
    else if (pictographs !== undefined) tokens += 2 * codePointCount(pictographs);
    else if (symbols !== undefined) tokens += Math.ceil(codePointCount(symbols) / 2);
    else if (other !== undefined) tokens += 1;
  }
  return tokens;
}

/**
 * What one image costs in a prompt, at most. Gemma 4 on Workers AI charges about 280 tokens for
 * any image (measured, 160×96 to 1536×1024); others charge by size, and an image the browser
 * sends is at most 1,280 pixels on a side (IMAGE_LIMITS in @nexus/shared).
 */
export const IMAGE_TOKENS = 1_200;

/** The estimated cost of one chat message: text, images and overhead. */
export function estimateMessageTokens(message: {
  readonly content: string;
  readonly images?: readonly unknown[] | undefined;
}): number {
  return (
    estimateTokens(message.content) +
    (message.images?.length ?? 0) * IMAGE_TOKENS +
    MESSAGE_OVERHEAD_TOKENS
  );
}

function wordTokens(word: string): number {
  const length = codePointCount(word);
  // Common English words are one token each; long ones and identifiers split every ~6 letters.
  if (ASCII_WORD.test(word)) return Math.ceil(length / 6);
  if (CJK.test(word)) return length;
  if (DENSE.test(word)) return Math.ceil(length / 1.5);
  // Accented Latin, Cyrillic, Greek, Arabic, Hebrew and the like.
  return Math.ceil(length / 3);
}

function spaceTokens(space: string): number {
  // A single space joins the word after it. A line break (with any indentation) is a token,
  // and long runs of spaces cost about one token per eight.
  if (!space.includes('\n')) return space.length === 1 ? 0 : Math.ceil(space.length / 8);
  return 1 + Math.floor(space.length / 8);
}
