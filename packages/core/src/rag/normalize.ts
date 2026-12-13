import { codePointCount } from '../conversation/text';

/**
 * Text from documents, made safe to index and to put in a prompt (SECURITY §6.2). A document can
 * hide instructions in characters no reader sees, or write a model's own chat-template tokens as
 * text. Both are removed or defused before anything is stored, so search, citations and prompts
 * all see the same text.
 */

/**
 * Unicode tag characters (U+E0000–E007F) spell out hidden ASCII, and variation selectors 17–256
 * (U+E0100–E01EF) can carry a payload one byte at a time.
 */
// eslint-disable-next-line no-misleading-character-class -- these code points are what is removed
const HIDDEN = /[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/**
 * Invisible formatting with no use in running text: the soft hyphen, the Mongolian vowel
 * separator, the zero-width space, the word joiner and invisible operators, the byte order mark,
 * and the bidirectional overrides and isolates of "Trojan Source" attacks. Right-to-left marks
 * stay, because right-to-left text needs them.
 */
const INVISIBLE = /[\u00AD\u180E\u200B\u2060-\u2064\uFEFF\u202A-\u202E\u2066-\u2069]/gu;

/** Zero-width (non-)joiners shape some scripts and emoji, but never belong next to ASCII. */
const ASCII_JOINERS = /(?<=[\u0021-\u007E])[\u200C\u200D]+|[\u200C\u200D]+(?=[\u0021-\u007E])/gu;

/** One variation selector chooses how a character looks; a run of them is a payload. */
const SELECTOR_RUNS = /(?<=[\uFE00-\uFE0F])[\uFE00-\uFE0F]+/gu;

/** Control characters other than tab and line feed. */
// eslint-disable-next-line no-control-regex -- control characters are what is removed
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/gu;

/** Half of a surrogate pair on its own: broken text, which the database can't store. */
const LONE_SURROGATES = /\p{Cs}/gu;
const REPLACEMENT_CHARACTER = String.fromCodePoint(0xfffd);

/** Carriage returns and the Unicode line and paragraph separators. */
const LINE_BREAKS = /\r\n?|[\u0085\u2028\u2029]/gu;

/**
 * Chat-template tokens of common models, written as text: ChatML and Harmony (`<|im_start|>`,
 * `<|channel|>`), Llama (`[INST]`, `<<SYS>>`, `<|eot_id|>`) and Gemma (`<start_of_turn>`).
 */
const TEMPLATE_TOKENS =
  /<\|[A-Za-z0-9_]{1,32}\|>|\[\/?INST\]|<<\/?SYS>>|<\/?(?:start_of_turn|end_of_turn)>/gu;

/** Look-alikes that keep a defused token readable, while no tokenizer takes it for the real one. */
const LOOK_ALIKES: Readonly<Record<string, string>> = { '<': '‹', '>': '›', '[': '⟦', ']': '⟧' };

/** What `inspectUntrusted` removed or defused. */
export interface UntrustedReport {
  readonly text: string;
  /** Hidden characters removed: tag characters, invisible formatting and payload selectors. */
  readonly hidden: number;
  /** Chat-template tokens defused. */
  readonly templateTokens: number;
}

/** The text with hidden characters removed and chat-template tokens defused, and what was found. */
export function inspectUntrusted(raw: string): UntrustedReport {
  let hidden = 0;
  const count = (match: string) => {
    hidden += codePointCount(match);
    return '';
  };
  let templateTokens = 0;
  const text = raw
    .replace(LONE_SURROGATES, REPLACEMENT_CHARACTER)
    .normalize('NFC')
    .replace(LINE_BREAKS, '\n')
    .replace(HIDDEN, count)
    .replace(INVISIBLE, count)
    .replace(ASCII_JOINERS, count)
    .replace(SELECTOR_RUNS, count)
    .replace(CONTROLS, '')
    .replace(TEMPLATE_TOKENS, (token) => {
      templateTokens += 1;
      return token.replace(/[<>[\]]/g, (character) => LOOK_ALIKES[character] ?? character);
    });
  return { text, hidden, templateTokens };
}

/** The text with hidden characters removed and chat-template tokens defused. */
export function normalizeUntrusted(raw: string): string {
  return inspectUntrusted(raw).text;
}

/**
 * A name a person typed (a title, a file name, a heading), cleaned like a document's text and
 * kept to one line: every run of white space, line breaks included, becomes one space.
 */
export function normalizeUntrustedLine(raw: string): string {
  return normalizeUntrusted(raw).replace(/\s+/gu, ' ').trim();
}
