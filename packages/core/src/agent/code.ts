import { z } from 'zod';
import { counted } from './documents';
import { defineTool, ToolError, type Tool } from './tools';

/**
 * Code explanation for the agent (Phase 7). The code is read from the conversation, not copied
 * into the call, so the model never pays to write it out again: the tool numbers its lines, names
 * its language and outlines its classes and functions, so an answer can point at exact lines.
 * Nothing is run (SECURITY §7). The outline is read with patterns, not a parser: good for
 * pointing the way, not a guarantee.
 */
export const CODE_LIMITS = {
  /** Lines shown from one block. */
  maxLinesPerBlock: 300,
  /** Lines shown in all. */
  maxLines: 600,
  /** Items in one block's outline. */
  maxOutline: 60,
} as const;

type Style = 'braces' | 'indent' | 'none';

interface Language {
  readonly name: string;
  readonly fences: readonly string[];
  readonly style: Style;
  /** Signs of the language in code without a fence, each worth a point. */
  readonly signs: readonly RegExp[];
}

const LANGUAGES = {
  python: {
    name: 'Python',
    fences: ['py', 'python', 'python3'],
    style: 'indent',
    signs: [
      /^\s*def \w+\(.*\)\s*(->.*)?:\s*$/m,
      /^\s*(from [\w.]+ )?import \w+/m,
      /\bself\./,
      /^\s*elif\b/m,
      /\bprint\(/,
      /\b(None|True|False)\b/,
    ],
  },
  typescript: {
    name: 'TypeScript',
    fences: ['ts', 'typescript', 'tsx', 'mts', 'cts'],
    style: 'braces',
    signs: [
      /^\s*(export )?interface \w+/m,
      /^\s*(export )?type \w+(<[^>]*>)? =/m,
      /:\s*(string|number|boolean|void|unknown)\b/,
      /\bas const\b/,
      /^\s*import .* from ['"]/m,
      /=>/,
    ],
  },
  javascript: {
    name: 'JavaScript',
    fences: ['js', 'javascript', 'jsx', 'mjs', 'cjs', 'node'],
    style: 'braces',
    signs: [
      /\bfunction\s*\w*\s*\(/,
      /^\s*(const|let|var) \w+ =/m,
      /=>/,
      /\bconsole\.\w+\(/,
      /\brequire\(['"]/,
      /^\s*(export|import) /m,
    ],
  },
  java: {
    name: 'Java',
    fences: ['java'],
    style: 'braces',
    signs: [
      /\bpublic (static )?(class|void|interface)\b/,
      /\bSystem\.out\.print/,
      /^\s*package [\w.]+;/m,
      /^\s*import [\w.]+(\.\*)?;/m,
      /\b(private|protected) \w+(<[^>]*>)? \w+( =|;)/,
    ],
  },
  csharp: {
    name: 'C#',
    fences: ['cs', 'csharp', 'c#'],
    style: 'braces',
    signs: [
      /^\s*using System[\w.]*;/m,
      /\bnamespace [\w.]+/,
      /\bConsole\.Write(Line)?\(/,
      /\{ get; (private )?set; \}/,
    ],
  },
  cpp: {
    name: 'C++',
    fences: ['cpp', 'c++', 'cc', 'cxx', 'hpp'],
    style: 'braces',
    signs: [/\bstd::/, /\bcout\s*<</, /^\s*#include <\w+>/m, /\btemplate\s*</, /::/],
  },
  c: {
    name: 'C',
    fences: ['c', 'h'],
    style: 'braces',
    signs: [/^\s*#include <\w+\.h>/m, /\bprintf\(/, /\bint main\(/, /\bmalloc\(/],
  },
  go: {
    name: 'Go',
    fences: ['go', 'golang'],
    style: 'braces',
    signs: [/^\s*package \w+\s*$/m, /^\s*func /m, /\bfmt\.\w+\(/, /:=/],
  },
  rust: {
    name: 'Rust',
    fences: ['rs', 'rust'],
    style: 'braces',
    signs: [/^\s*(pub )?fn \w+/m, /\blet mut\b/, /\bprintln!\(/, /^\s*impl\b/m, /->\s*\w+/],
  },
  kotlin: {
    name: 'Kotlin',
    fences: ['kt', 'kotlin', 'kts'],
    style: 'braces',
    signs: [/^\s*fun \w+/m, /\bval \w+/, /\bprintln\(/, /^\s*data class\b/m],
  },
  swift: {
    name: 'Swift',
    fences: ['swift'],
    style: 'braces',
    signs: [/^\s*func \w+/m, /\blet \w+\s*[:=]/, /^\s*import (UIKit|Foundation|SwiftUI)/m],
  },
  php: {
    name: 'PHP',
    fences: ['php'],
    style: 'braces',
    signs: [/<\?php/, /\$\w+\s*=/, /\becho\b/, /->\w+\(/],
  },
  ruby: {
    name: 'Ruby',
    fences: ['rb', 'ruby'],
    style: 'none',
    signs: [/^\s*def \w+[?!]?\s*(\(.*\))?\s*$/m, /^\s*end\s*$/m, /\bputs\b/, /^\s*require ['"]/m],
  },
  sql: {
    name: 'SQL',
    fences: ['sql', 'psql', 'mysql', 'postgres', 'postgresql', 'sqlite'],
    style: 'none',
    signs: [
      /\bselect\b[\s\S]+\bfrom\b/i,
      /\binsert into\b/i,
      /\bcreate (table|index|view)\b/i,
      /\bwhere\b/i,
    ],
  },
  shell: {
    name: 'Shell',
    fences: ['sh', 'bash', 'shell', 'zsh', 'console'],
    style: 'none',
    signs: [
      /^#!\/(usr\/)?bin\/(env )?(ba|z)?sh/m,
      /^\s*(fi|done|esac)\s*$/m,
      /\$\{?\w+\}?/,
      /^\s*echo /m,
    ],
  },
  html: {
    name: 'HTML',
    fences: ['html', 'htm', 'xml', 'svg', 'vue'],
    style: 'none',
    signs: [/<!doctype html>/i, /<\/?(html|div|span|body|head|p|a)\b/i],
  },
  css: {
    name: 'CSS',
    fences: ['css', 'scss', 'sass', 'less'],
    style: 'braces',
    signs: [/^\s*[.#]?[\w-]+(\s+[\w.#-]+)*\s*\{\s*$/m, /^\s*[\w-]+:\s*[^;]+;\s*$/m, /@media\b/],
  },
  json: { name: 'JSON', fences: ['json', 'jsonc'], style: 'none', signs: [] },
  yaml: {
    name: 'YAML',
    fences: ['yaml', 'yml'],
    style: 'none',
    signs: [/^[\w-]+:\s*$/m, /^\s+- \w+/m],
  },
} satisfies Record<string, Language>;

type LanguageId = keyof typeof LANGUAGES;
const LANGUAGE_IDS = Object.keys(LANGUAGES) as LanguageId[];

/** A block of code, as written in the message. */
export interface CodeBlock {
  /** The word after the opening fence, if any. */
  readonly fence: string | undefined;
  readonly text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^\n`]*$/;

/**
 * The fenced code blocks in a message, or, when it has none but reads as code throughout, the
 * whole message. An unclosed fence runs to the end, as Markdown has it.
 */
export function codeBlocks(message: string): CodeBlock[] {
  const lines = message.split(/\r?\n/);
  const blocks: CodeBlock[] = [];
  for (let index = 0; index < lines.length; index++) {
    const open = FENCE.exec(lines[index] ?? '');
    if (!open) continue;
    const marker = open[1] ?? '```';
    const body: string[] = [];
    let end = index + 1;
    for (; end < lines.length; end++) {
      const line = lines[end] ?? '';
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close?.[1]?.startsWith(marker[0] ?? '`') && close[1].length >= marker.length) break;
      body.push(line);
    }
    const text = trimBlankLines(body.join('\n'));
    if (text !== '')
      blocks.push({ fence: open[2] === '' ? undefined : open[2]?.toLowerCase(), text });
    index = end;
  }
  if (blocks.length > 0) return blocks;
  const whole = trimBlankLines(message);
  const lineCount = whole.split('\n').length;
  return lineCount >= 2 && guessLanguage(whole).score >= 2
    ? [{ fence: undefined, text: whole }]
    : [];
}

function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
}

function guessLanguage(text: string): { id: LanguageId | undefined; score: number } {
  if (/^\s*[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return { id: 'json', score: 3 };
    } catch {
      // Not JSON: go on.
    }
  }
  let best: { id: LanguageId | undefined; score: number } = { id: undefined, score: 0 };
  for (const id of LANGUAGE_IDS) {
    const score = LANGUAGES[id].signs.filter((sign: RegExp) => sign.test(text)).length;
    if (score > best.score) best = { id, score };
  }
  return best;
}

/** A block's language: named by its fence, or guessed from its text. */
export function codeLanguage(block: CodeBlock): {
  readonly id: LanguageId | undefined;
  readonly name: string;
  readonly named: boolean;
} {
  const fence = block.fence;
  if (fence !== undefined) {
    const id = LANGUAGE_IDS.find((key) =>
      (LANGUAGES[key].fences as readonly string[]).includes(fence),
    );
    if (id !== undefined) return { id, name: LANGUAGES[id].name, named: true };
  }
  const { id, score } = guessLanguage(block.text);
  if (id !== undefined && score >= 2) return { id, name: LANGUAGES[id].name, named: false };
  return { id: undefined, name: fence ?? 'unknown', named: fence !== undefined };
}

export interface OutlineItem {
  readonly kind: string;
  readonly name: string;
  /** Lines from 1. */
  readonly start: number;
  readonly end: number | undefined;
}

interface Definition {
  readonly pattern: RegExp;
  readonly kind: string;
}

const C_LIKE_TYPES: Definition = {
  pattern:
    /^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|export|default|pub(?:\([^)]*\))?|open|data|inline|value)\s+)*(class|struct|interface|enum|trait|impl|record|object|protocol|extension|namespace|module)\s+([A-Za-z_][\w]*)/,
  kind: '',
};

const DEFINITIONS: Partial<Record<LanguageId, readonly Definition[]>> = {
  python: [
    { pattern: /^\s*class\s+([A-Za-z_]\w*)/, kind: 'class' },
    { pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
  ],
  javascript: [
    {
      pattern: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
      kind: 'class',
    },
    {
      pattern:
        /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[(<]/,
      kind: 'function',
    },
    {
      pattern:
        /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::\s*[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
      kind: 'function',
    },
    { pattern: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
    { pattern: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/, kind: 'type' },
    {
      pattern:
        /^\s+(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*(?!(?:if|for|while|switch|catch|function|return|else)\b)([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/,
      kind: 'method',
    },
  ],
  go: [
    { pattern: /^\s*func\s+\([^)]*\)\s*([A-Za-z_]\w*)\s*\(/, kind: 'method' },
    { pattern: /^\s*func\s+([A-Za-z_]\w*)\s*[(<[]/, kind: 'function' },
    { pattern: /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/, kind: 'type' },
  ],
  rust: [
    C_LIKE_TYPES,
    {
      pattern:
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
      kind: 'function',
    },
  ],
  kotlin: [
    C_LIKE_TYPES,
    {
      pattern: /^\s*(?:\w+\s+)*fun\s+(?:<[^>]*>\s*)?(?:\w+\.)?([A-Za-z_]\w*)\s*\(/,
      kind: 'function',
    },
  ],
  swift: [
    C_LIKE_TYPES,
    { pattern: /^\s*(?:@\w+\s+)*(?:\w+\s+)*func\s+([A-Za-z_]\w*)/, kind: 'function' },
  ],
  php: [
    C_LIKE_TYPES,
    {
      pattern:
        /^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+([A-Za-z_]\w*)\s*\(/,
      kind: 'function',
    },
  ],
  ruby: [
    { pattern: /^\s*(class|module)\s+([A-Z]\w*(?:::[A-Z]\w*)*)/, kind: '' },
    { pattern: /^\s*def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/, kind: 'method' },
  ],
  shell: [{ pattern: /^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{?\s*$/, kind: 'function' }],
  sql: [
    {
      pattern: /^\s*(select|insert|update|delete|create|alter|drop|with|merge)\b/i,
      kind: 'statement',
    },
  ],
};

/** Functions and methods in the C family: a return type, a name, then brackets. */
const C_LIKE_FUNCTION: Definition = {
  pattern:
    /^\s*(?:(?:public|private|protected|internal|static|final|virtual|override|abstract|async|inline|extern|synchronized|unsafe|const|constexpr|unsigned|signed)\s+)*(?!(?:if|for|while|switch|catch|return|else|new|delete|throw|using)\b)[A-Za-z_][\w<>,[\]:*&?.]*(?:\s+[\w<>,[\]:*&?.]+)*\s+\**&?([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:noexcept\s*)?(?:throws\s+[\w.,\s]+)?\{?\s*$/,
  kind: 'function',
};

function definitionsFor(id: LanguageId | undefined): readonly Definition[] {
  if (id === undefined) return [];
  if (id === 'typescript') return DEFINITIONS.javascript ?? [];
  if (id === 'java' || id === 'csharp' || id === 'cpp' || id === 'c') {
    return [C_LIKE_TYPES, C_LIKE_FUNCTION];
  }
  return DEFINITIONS[id] ?? [];
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0].replace(/\t/g, '    ').length ?? 0;

/**
 * The line a braced body closes on (from 0). The body must open on the definition's line, or
 * on the next as `{` alone; a `;` before it means a declaration without one.
 */
function braceEnd(lines: readonly string[], start: number): number | undefined {
  let depth = 0;
  let opened = false;
  let quote: string | undefined;
  let blockComment = false;
  for (let row = start; row < lines.length; row++) {
    const line = lines[row] ?? '';
    if (!opened && row > start && !/^\s*\{/.test(line)) return undefined;
    for (let col = 0; col < line.length; col++) {
      const char = line[col];
      const pair = line.slice(col, col + 2);
      if (blockComment) {
        if (pair === '*/') {
          blockComment = false;
          col += 1;
        }
      } else if (quote !== undefined) {
        if (char === '\\') col += 1;
        else if (char === quote) quote = undefined;
      } else if (pair === '//') {
        break;
      } else if (pair === '/*') {
        blockComment = true;
        col += 1;
      } else if (char === '"' || char === "'" || char === '`') {
        quote = char;
      } else if (char === ';' && !opened) {
        return undefined;
      } else if (char === '{') {
        depth += 1;
        opened = true;
      } else if (char === '}') {
        depth -= 1;
        if (opened && depth === 0) return row;
      }
    }
    // A string other than a template string ends with its line.
    if (quote !== '`') quote = undefined;
  }
  return undefined;
}

/** The last line of an indented body that starts at `start` (from 0). */
function indentEnd(lines: readonly string[], start: number): number {
  const base = indentOf(lines[start] ?? '');
  let end = start;
  for (let row = start + 1; row < lines.length; row++) {
    const line = lines[row] ?? '';
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    if (indentOf(line) <= base) break;
    end = row;
  }
  return end;
}

/** The classes, functions and other definitions in code, with the lines each spans. */
export function outlineCode(text: string, language: LanguageId | undefined): OutlineItem[] {
  const definitions = definitionsFor(language);
  const style: Style = language === undefined ? 'none' : LANGUAGES[language].style;
  const lines = text.split('\n');
  const items: OutlineItem[] = [];
  for (const [row, line] of lines.entries()) {
    for (const { pattern, kind } of definitions) {
      const match = pattern.exec(line);
      if (!match) continue;
      // A pattern with two groups names its kind in the first.
      const named = match[2] === undefined ? kind : (match[1] ?? kind).toLowerCase();
      const name = match[2] ?? match[1] ?? '';
      const end =
        style === 'braces'
          ? braceEnd(lines, row)
          : style === 'indent'
            ? indentEnd(lines, row)
            : undefined;
      const inClass = items.some(
        (item) =>
          (item.kind === 'class' || item.kind === 'impl') &&
          item.end !== undefined &&
          item.start <= row &&
          item.end >= row,
      );
      items.push({
        kind: named === 'function' && inClass ? 'method' : named,
        name,
        start: row + 1,
        end: end === undefined ? undefined : end + 1,
      });
      break;
    }
    if (items.length >= CODE_LIMITS.maxOutline) break;
  }
  return items;
}

function lineRange(item: OutlineItem): string {
  return item.end === undefined || item.end === item.start
    ? `line ${String(item.start)}`
    : `lines ${String(item.start)}–${String(item.end)}`;
}

function outlineText(items: readonly OutlineItem[]): string {
  return items
    .map((item) => {
      const inside = items.some(
        (other) =>
          other !== item &&
          other.end !== undefined &&
          other.start < item.start &&
          other.end >= (item.end ?? item.start),
      );
      return `${inside ? '  ' : ''}- ${lineRange(item)}: ${item.kind} ${item.name}`;
    })
    .join('\n');
}

function numbered(text: string, maxLines: number): { text: string; shown: number; total: number } {
  const lines = text.split('\n');
  const shown = lines.slice(0, maxLines);
  const width = String(shown.length).length;
  return {
    text: shown.map((line, index) => `${String(index + 1).padStart(width)}| ${line}`).join('\n'),
    shown: shown.length,
    total: lines.length,
  };
}

const CodeArguments = z.strictObject({
  from: z
    .enum(['message', 'last_answer'])
    .default('message')
    .describe("message: the user's latest message. last_answer: your previous answer."),
  block: z
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe('Which code block, counting from 1. Every block when left out.'),
});

export interface CodeSources {
  /** The user's latest message. */
  readonly message: string;
  /** The assistant's previous answer, if there is one. */
  readonly lastAnswer?: string | undefined;
}

/** The code explanation tool, reading the code from this turn's conversation. */
export function explainCodeTool(sources: CodeSources): Tool {
  return defineTool({
    name: 'explain_code',
    version: 1,
    description:
      "Reads the code in the user's latest message (or in your previous answer) and gives it " +
      'back with numbered lines, its language, and an outline of its classes and functions ' +
      'with the lines each spans. Use it before explaining or reviewing code of more than a ' +
      'few lines, so you can point at exact lines. It runs nothing.',
    permission: 'read_only',
    arguments: CodeArguments,
    timeoutMs: 2_000,
    maxResultChars: 24_000,
    maxRequests: 0,
    run: ({ from, block }) => {
      const where = from === 'message' ? "the user's latest message" : 'your previous answer';
      const found = codeBlocks(from === 'message' ? sources.message : (sources.lastAnswer ?? ''));
      if (found.length === 0) throw new ToolError(`There is no code in ${where}.`);
      if (block !== undefined && block > found.length) {
        throw new ToolError(
          `${where.charAt(0).toUpperCase()}${where.slice(1)} has ${String(found.length)} code ` +
            `block${found.length === 1 ? '' : 's'}, not ${String(block)}.`,
        );
      }
      const chosen =
        block === undefined
          ? found.map((one, index) => ({ one, n: index + 1 }))
          : found.slice(block - 1, block).map((one) => ({ one, n: block }));

      const notes: string[] = [];
      const shownBlocks: string[] = [];
      const output: Record<string, unknown>[] = [];
      let room: number = CODE_LIMITS.maxLines;
      for (const { one, n } of chosen) {
        if (room <= 0) {
          notes.push(`Block ${String(n)} is left out: the blocks before it used the room.`);
          continue;
        }
        const language = codeLanguage(one);
        const lines = numbered(one.text, Math.min(room, CODE_LIMITS.maxLinesPerBlock));
        room -= lines.shown;
        const outline = outlineCode(one.text, language.id);
        const label =
          found.length > 1 ? `Block ${String(n)} of ${String(found.length)}` : 'The code';
        const how = language.named ? 'named in its fence' : 'guessed from the code';
        const languageNote =
          language.id === undefined ? 'its language unknown' : `${language.name} (${how})`;
        notes.push(
          `${label}: ${languageNote}, ${String(lines.total)} line${lines.total === 1 ? '' : 's'}` +
            (lines.shown < lines.total
              ? `, of which the first ${String(lines.shown)} are shown`
              : '') +
            '.' +
            (outline.length > 0 ? `\nOutline:\n${outlineText(outline)}` : ''),
        );
        shownBlocks.push(`${found.length > 1 ? `Block ${String(n)}\n` : ''}${lines.text}`);
        output.push({ block: n, language: language.name, lines: lines.total, outline });
      }
      const several = found.length > 1;
      const languages = [...new Set(output.map((one) => String(one.language)))].join(', ');
      const lineCount = output.reduce((sum, one) => sum + Number(one.lines), 0);
      return Promise.resolve({
        text:
          `Code from ${where}, with its lines numbered so you can point at them ("line 7", ` +
          `"lines 4–12"${several ? ', "block 2, line 3"' : ''}).\n\n${notes.join('\n\n')}`,
        data: { label: 'code', text: shownBlocks.join('\n\n') },
        summary: `Read ${counted(lineCount, 'line')} of ${languages}`,
        output: { from, blocks: output },
      });
    },
  });
}
