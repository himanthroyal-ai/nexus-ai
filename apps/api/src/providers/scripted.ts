import {
  ChatModelError,
  type ChatChunk,
  type ChatModel,
  type ChatRequest,
  type ModelInfo,
} from '@nexus/core';

/**
 * Offline stand-in models for tests and for development without a key: no network, and the
 * same answer every time. modelCatalog() refuses them in production.
 *
 * Markers in the last user message change what they do:
 * - `[[slow]]` streams slowly, to test Stop.
 * - `[[fail]]` fails before the first word, as a provider outage would.
 * - `[[fallback]]` fails like `[[fail]]` on the first choice (scripted-chat) only, so the turn
 *   falls back to scripted-fast.
 * - `[[cut]]` writes a few words, then fails: an interrupted answer.
 * - `[[busy]]` answers with the provider's rate limit.
 * - `[[long]]` writes a long answer.
 * - `[[markdown]]` writes headings, a list, a table and code.
 */
export interface ScriptedModelOptions {
  /** `side` answers with the first words of the last message, as a title or summary. */
  readonly role?: 'chat' | 'side';
  /** Its name in SCRIPTED_MODELS. */
  readonly model?: string;
  readonly contextTokens?: number;
  readonly outputTokens?: number;
  /** The pause before each piece of the answer, in milliseconds. */
  readonly delayMs?: number;
}

/** The first choice for answers; `[[fallback]]` makes it fail. */
const FIRST_CHOICE = 'scripted-chat';

/**
 * The offline models, for the router in tests and in development without a key: an answer
 * model that ranks first for answers, and a fast one that ranks first for side tasks.
 */
export const SCRIPTED_MODELS: readonly ModelInfo[] = [
  {
    id: `scripted:${FIRST_CHOICE}`,
    provider: 'scripted',
    model: FIRST_CHOICE,
    family: FIRST_CHOICE,
    name: 'Scripted chat',
    tier: 'reasoning',
    contextWindow: 8_000,
    answerTokens: 2_048,
    capabilities: ['tools', 'json', 'reasoning'],
    limits: { kind: 'local' },
    qualityPrior: 0.8,
  },
  {
    id: 'scripted:scripted-fast',
    provider: 'scripted',
    model: 'scripted-fast',
    family: 'scripted-fast',
    name: 'Scripted fast',
    tier: 'fast',
    contextWindow: 8_000,
    answerTokens: 2_048,
    capabilities: ['tools', 'json', 'reasoning'],
    limits: { kind: 'local' },
    qualityPrior: 0.6,
  },
];

const SLOW_DELAY_MS = 400;
/** Up to three words with the whitespace after them: pieces that join back into the answer. */
const PIECE = /(?:\S+\s*){1,3}/g;
const MARKER = /\[\[(slow|fail|fallback|cut|busy|long|markdown)\]\]/g;

const MARKDOWN_ANSWER = [
  '## A scripted answer',
  '',
  'Some **bold** text, some *italic* text and a [link](https://example.com).',
  '',
  '- First point',
  '- Second point',
  '',
  '| Language | Typing |',
  '| --- | --- |',
  '| TypeScript | Static |',
  '| Python | Dynamic |',
  '',
  '```ts',
  'export function greet(name: string): string {',
  '  return `Hello, ${name}!`;',
  '}',
  '```',
].join('\n');

export function scriptedModel(options: ScriptedModelOptions = {}): ChatModel {
  const role = options.role ?? 'chat';
  const model = options.model ?? FIRST_CHOICE;
  const delayMs = options.delayMs ?? 15;

  return {
    info: {
      provider: 'scripted',
      model,
      contextTokens: options.contextTokens ?? 8_000,
      outputTokens: options.outputTokens ?? (role === 'chat' ? 2_048 : 1_024),
    },

    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatChunk> {
      const last = request.messages.findLast((m) => m.role === 'user')?.content ?? '';
      const markers = new Set([...last.matchAll(MARKER)].map((match) => match[1]));
      const text = last.replace(MARKER, '').trim();

      await pause(delayMs, signal);
      if (markers.has('fail') || (markers.has('fallback') && model === FIRST_CHOICE)) {
        throw new ChatModelError('unavailable', 'Scripted outage');
      }
      if (markers.has('busy')) {
        throw new ChatModelError('rate_limited', 'Scripted rate limit', {
          status: 429,
          retryAfterMs: 7_000,
        });
      }

      const answer =
        role === 'side'
          ? firstWords(text, 6)
          : markers.has('markdown')
            ? MARKDOWN_ANSWER
            : markers.has('long')
              ? longAnswer()
              : `You said: “${text.slice(0, 120)}”. This is the offline test model, so no AI ` +
                `provider was called. It received ${String(request.messages.length)} messages.`;

      const cutAfter = markers.has('cut') ? 2 : Infinity;
      for (const [index, piece] of (answer.match(PIECE) ?? []).entries()) {
        if (index >= cutAfter) throw new ChatModelError('unavailable', 'Scripted cut-off');
        yield { type: 'text', text: piece };
        await pause(markers.has('slow') ? SLOW_DELAY_MS : delayMs, signal);
      }
      yield { type: 'finish', reason: 'stop' };
      yield {
        type: 'usage',
        inputTokens: Math.ceil(request.messages.reduce((n, m) => n + m.content.length, 0) / 4),
        outputTokens: Math.ceil(answer.length / 4),
      };
    },
  };
}

function firstWords(text: string, count: number): string {
  const words = text.split(/\s+/).filter(Boolean).slice(0, count).join(' ');
  return words.replace(/[\p{P}\s]+$/u, '') || 'Scripted';
}

function longAnswer(): string {
  return Array.from(
    { length: 40 },
    (_, i) => `Paragraph ${String(i + 1)}: a long scripted answer, for testing scrolling.`,
  ).join('\n\n');
}

/** Waits, unless the caller aborts first. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ChatModelError('cancelled', 'The request was cancelled'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ChatModelError('cancelled', 'The request was cancelled'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
