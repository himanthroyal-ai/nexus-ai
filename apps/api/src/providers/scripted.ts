import {
  ChatModelError,
  FOUND_RESULTS_LEAD,
  imageInfo,
  RESEARCH_NO_SOURCES_LEAD,
  RESEARCH_PLAN_LEAD,
  RESEARCH_RESULTS_LEAD,
  type ChatChunk,
  type ChatMessage,
  type ChatModel,
  type ChatRequest,
  type ModelInfo,
  type ToolCall,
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
 * - `[[code]]` writes Python and JavaScript to run in the browser's sandbox: one that prints and
 *   returns a value, one that reads a CSV file it is given, ones that try the network, one that
 *   never ends, and one that leaves a timer behind to catch the network later.
 * - `[[remember]]` makes the memory extraction propose the message as a memory, and
 *   `[[update]]` as a replacement for the first memory it was shown.
 * - `[[system]]` repeats the system prompt, so a test can see the user's settings (language,
 *   answer length, instructions) reached the model.
 *
 * With passages from documents in its prompt, the answer is the first passage's first sentence,
 * citing it as [1]; `[[passages]]` instead repeats every passage's text as the prompt holds it,
 * so a test can see what reached the model.
 *
 * When the request offers tools, `[[tool:<name> <json arguments>]]` makes a tool call: one marker
 * a step, in order, or all at once with `[[parallel]]`. The arguments go out as written, so a
 * test can send broken ones. Once every marked call has its result, the answer repeats them; after
 * a web search or a page read, it is the first sentence of the last one's first page instead,
 * citing the page by its number.
 *
 * Asked to plan research, it plans two searches: the message, and the message with "facts".
 * Given the research's sources, the answer is the first sentence of each of the first three,
 * each citing its source.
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
    capabilities: ['tools', 'json', 'vision', 'reasoning'],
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
const MARKER =
  /\[\[(slow|fail|fallback|cut|busy|long|markdown|code|remember|update|passages|parallel|system)\]\]/g;
/** `[[tool:<name> <json arguments>]]`: a call to make when the request offers tools. */
const TOOL_MARKER = /\[\[tool:([A-Za-z0-9_-]+)(?:\s+(\{[\s\S]*?\}))?\]\]/g;
/** How the memory extraction prompt starts (packages/core/src/memory/extraction.ts). */
const EXTRACTION_PROMPT = "You keep a user's long-term memory";
/**
 * A web tool's fenced result (packages/core/src/agent/web.ts): the first page's `[n]` header,
 * its address, then its text.
 */
const WEB_RESULT = /<<web:[A-Za-z0-9]+>>\n\[(\d+)\][^\n]*\n\S+\n([\s\S]*?)\n?<<\/web:/;
const WEB_RESULTS = new RegExp(WEB_RESULT.source, 'g');
/** The fenced passages in an answer's prompt (packages/core/src/rag/retrieval.ts). */
const DOCUMENTS = /<<documents:[A-Za-z0-9]+>>\n([\s\S]*?)\n<<\/documents:[A-Za-z0-9]+>>/;
/** The user's message, as a side task's prompt fences it (fenceUntrusted). */
const FENCED_MESSAGE = /<<message:[A-Za-z0-9]+>>\n([\s\S]*?)\n<<\/message:/;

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

const CODE_ANSWER = [
  'Here is some code to run.',
  '',
  '```python',
  'import os, statistics',
  'print("Hello from Python")',
  'for name in sorted(os.listdir(".")):',
  '    print("file:", name)',
  'statistics.mean([1, 2, 3, 4])',
  '```',
  '',
  '```python',
  'import csv',
  'with open("sales.csv", newline="") as f:',
  '    rows = list(csv.DictReader(f))',
  'total = sum(float(row["amount"]) for row in rows)',
  'print(f"{len(rows)} sales, {total:.2f} in all")',
  '```',
  '',
  '```javascript',
  'console.log("Hello from JavaScript");',
  'console.error(Object.keys(files).join(", ") || "no files");',
  '[1, 2, 3].map((n) => n * 2)',
  '```',
  '',
  '```py',
  'import js',
  'for name in ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker"]:',
  '    print(name, hasattr(js, name))',
  'print("fetch on the prototype", hasattr(js.WorkerGlobalScope.prototype, "fetch"))',
  'print("caught by an earlier run", hasattr(js, "caughtFetch"))',
  'await js.fetch("https://example.com/")',
  '```',
  '',
  '```js',
  'fetch("https://example.com/")',
  '```',
  '',
  '```python',
  'while True:',
  '    pass',
  '```',
  '',
  '```python',
  'import js',
  'from pyodide.ffi import create_proxy',
  '',
  'def watch():',
  '    if hasattr(js, "fetch"):',
  '        js.caughtFetch = js.fetch',
  '',
  'js.setInterval(create_proxy(watch), 0)',
  'print("watching")',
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
      // The user's message: not the app's, which gives results, or asks for a research plan.
      const asked = request.messages.findLastIndex((m) => m.role === 'user' && !fromApp(m));
      const last = request.messages[asked]?.content ?? '';
      const markers = new Set([...last.matchAll(MARKER)].map((match) => match[1]));
      const text = withoutMarkers(last);
      // The turn so far: the calls made since the user's message, and their results.
      const turn = asked === -1 ? [] : request.messages.slice(asked + 1);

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

      const calls = role === 'chat' ? nextCalls(request, last, turn, markers.has('parallel')) : [];
      if (calls.length > 0) {
        for (const call of calls) yield { type: 'tool_call', call };
        yield { type: 'finish', reason: 'tool_calls' };
        yield usage(request, calls.map((call) => call.name + call.arguments).join(''));
        return;
      }

      const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
      const passages = promptPassages(system);
      const answer =
        role === 'chat' && asksForPlan(request.messages.at(-1))
          ? researchPlan(text)
          : role === 'side' && system.startsWith(EXTRACTION_PROMPT)
            ? scriptedMemories(last)
            : role === 'side'
              ? firstWords(withoutMarkers(FENCED_MESSAGE.exec(last)?.[1] ?? last), 6)
              : markers.has('markdown')
                ? MARKDOWN_ANSWER
                : markers.has('code')
                  ? CODE_ANSWER
                  : markers.has('long')
                    ? longAnswer()
                    : markers.has('system')
                      ? system
                      : markers.has('passages')
                        ? passages.join('\n\n') || 'No passages were in the prompt.'
                        : (fromResearch(turn) ??
                          fromTools(turn) ??
                          fromImages(request.messages) ??
                          (passages[0] !== undefined
                            ? fromDocuments(passages[0])
                            : `You said: “${text.slice(0, 120)}”. This is the offline test model, so ` +
                              `no AI provider was called. It received ` +
                              `${String(request.messages.length)} messages.`));

      const cutAfter = markers.has('cut') ? 2 : Infinity;
      for (const [index, piece] of (answer.match(PIECE) ?? []).entries()) {
        if (index >= cutAfter) throw new ChatModelError('unavailable', 'Scripted cut-off');
        yield { type: 'text', text: piece };
        await pause(markers.has('slow') ? SLOW_DELAY_MS : delayMs, signal);
      }
      yield { type: 'finish', reason: 'stop' };
      yield usage(request, answer);
    },
  };
}

/**
 * An answer about the pictures in the prompt: what each file is, read from its own bytes, so a
 * test sees they arrived whole. None when the prompt shows none.
 */
function fromImages(messages: readonly ChatMessage[]): string | undefined {
  const images = messages.flatMap((message) =>
    message.role === 'user' ? (message.images ?? []) : [],
  );
  if (images.length === 0) return undefined;
  const seen = images.map((image) => {
    const info = imageInfo(Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0)));
    return info
      ? `a ${info.mimeType.slice('image/'.length).toUpperCase()} of ${String(info.width)}×` +
          `${String(info.height)} pixels`
      : 'an unreadable picture';
  });
  return `I can see ${String(images.length)} ${images.length === 1 ? 'picture' : 'pictures'}: ${seen.join(', ')}.`;
}

/** A message without the markers in it. */
function withoutMarkers(message: string): string {
  return message.replace(MARKER, '').replace(TOOL_MARKER, '').trim();
}

/**
 * The calls that the `[[tool:…]]` markers ask for next: the first one not made yet, or with
 * `[[parallel]]` all of them at once. None when the request offers no tools or rules them out.
 */
function nextCalls(
  request: ChatRequest,
  last: string,
  turn: readonly ChatMessage[],
  parallel: boolean,
): ToolCall[] {
  if ((request.tools ?? []).length === 0 || request.toolChoice === 'none') return [];
  const marked = [...last.matchAll(TOOL_MARKER)].map((match, index): ToolCall => ({
    id: `scripted_call_${String(index + 1)}`,
    name: match[1] ?? '',
    arguments: match[2] ?? '{}',
  }));
  const made = turn.reduce(
    (count, message) =>
      count + (message.role === 'assistant' ? (message.toolCalls?.length ?? 0) : 0),
    0,
  );
  if (parallel) return made === 0 ? marked : [];
  return marked.slice(made, made + 1);
}

/**
 * An answer from the last web page a tool showed in this turn: its first sentence, cited. None
 * when no web tool showed one.
 */
function fromWeb(turn: readonly ChatMessage[]): string | undefined {
  for (const message of [...turn].reverse()) {
    const match = webResultOf(message);
    // The first page's text ends where the next page's header starts.
    const line = match?.[2]
      ?.split(/\n\n(?=\[\d+\] )/u)[0]
      ?.split('\n')
      .map((part) => part.trim())
      .find((part) => part !== '' && !part.startsWith('(Section:') && part !== '…');
    if (match && line !== undefined) {
      const sentence = /^.*?[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;
      return `From the web: ${sentence.replace(/[.!?]+$/u, '')} [${match[1] ?? '1'}].`;
    }
  }
  return undefined;
}

/**
 * The app's message with the results of an answer with tools off (core's foundMessages), or
 * with a research run's sources.
 */
function isFound(message: ChatMessage): boolean {
  return (
    message.role === 'user' &&
    (message.content.startsWith(FOUND_RESULTS_LEAD) ||
      message.content.startsWith(RESEARCH_RESULTS_LEAD))
  );
}

/** A message from the app, not the user: results, or a research run's request or sources. */
function fromApp(message: ChatMessage): boolean {
  return (
    isFound(message) ||
    (message.role === 'user' &&
      (message.content.startsWith(RESEARCH_PLAN_LEAD) ||
        message.content.startsWith(RESEARCH_NO_SOURCES_LEAD)))
  );
}

/** Whether the app's last message asks for a research plan. */
function asksForPlan(message: ChatMessage | undefined): boolean {
  return message?.role === 'user' && message.content.startsWith(RESEARCH_PLAN_LEAD);
}

/** A research plan for the message: it, and it with "facts". */
function researchPlan(message: string): string {
  const query = message.replace(/\s+/g, ' ').trim().slice(0, 100);
  return JSON.stringify({ searches: [{ query }, { query: `${query} facts` }] });
}

/** The research's sources in the app's message: each "[n] header", its address, then its text. */
const RESEARCH_SOURCES = /<<web:[A-Za-z0-9]+>>\n([\s\S]*?)\n<<\/web:[A-Za-z0-9]+>>/;

/** An answer from a research run's sources: the first sentence of each of the first three. */
function fromResearch(turn: readonly ChatMessage[]): string | undefined {
  const message = turn.find(
    (one) => one.role === 'user' && one.content.startsWith(RESEARCH_RESULTS_LEAD),
  );
  const fenced = message && RESEARCH_SOURCES.exec(message.content)?.[1];
  if (fenced === undefined) return undefined;
  const sentences = fenced
    .split(/\n\n(?=\[\d+\] [^\n]*\n\S+\n)/u)
    .slice(0, 3)
    .flatMap((block) => {
      const [header = '', , ...text] = block.split('\n');
      const n = /^\[(\d+)\]/u.exec(header)?.[1];
      const line = text
        .map((part) => part.trim())
        .find((part) => part !== '' && !part.startsWith('(Section:') && part !== '…');
      if (n === undefined || line === undefined) return [];
      const sentence = /^.*?[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;
      return [`${sentence.replace(/[.!?]+$/u, '')} [${n}].`];
    });
  return sentences.length > 0 ? `From the research: ${sentences.join(' ')}` : undefined;
}

/** The web page a message shows: a tool's first, or the last of an answer's results. */
function webResultOf(message: ChatMessage): RegExpMatchArray | null {
  if (message.role === 'tool') return WEB_RESULT.exec(message.content);
  if (!isFound(message)) return null;
  return [...message.content.matchAll(WEB_RESULTS)].at(-1) ?? null;
}

/** An answer from the tool results in this turn: each tool's name and what it returned. */
function fromTools(turn: readonly ChatMessage[]): string | undefined {
  const web = fromWeb(turn);
  if (web !== undefined) return web;
  const names = new Map<string, string>();
  const results: string[] = [];
  for (const message of turn) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
    } else if (message.role === 'tool') {
      const name = names.get(message.toolCallId) ?? 'an unknown tool';
      const content = message.content.replace(/\s+/g, ' ').trim().slice(0, 200);
      results.push(`${name} returned ${content}`);
    } else if (isFound(message)) {
      const content = message.content.slice(FOUND_RESULTS_LEAD.length);
      results.push(`the tools returned ${content.replace(/\s+/g, ' ').trim().slice(0, 200)}`);
    }
  }
  return results.length > 0 ? `From the tools: ${results.join('; ')}.` : undefined;
}

/** Token counts, at about four characters a token. */
function usage(request: ChatRequest, output: string): ChatChunk {
  const input = request.messages.reduce((count, message) => count + message.content.length, 0);
  return {
    type: 'usage',
    inputTokens: Math.ceil(input / 4),
    outputTokens: Math.ceil(output.length / 4),
  };
}

/**
 * The offline extraction: the user's message, as one memory, when it carries [[remember]] (a
 * new memory) or [[update]] (replacing the first one shown); otherwise nothing.
 */
function scriptedMemories(prompt: string): string {
  const message = FENCED_MESSAGE.exec(prompt)?.[1] ?? '';
  const content = withoutMarkers(message).replace(/\s+/g, ' ').slice(0, 200);
  const memory = { kind: 'fact', content, importance: 0.8, confidence: 0.95 };
  if (content !== '' && message.includes('[[update]]') && prompt.includes('[m1]')) {
    return JSON.stringify({ memories: [{ action: 'update', id: 'm1', ...memory }] });
  }
  if (content !== '' && message.includes('[[remember]]')) {
    return JSON.stringify({ memories: [{ action: 'add', ...memory }] });
  }
  return '{"memories":[]}';
}

/** Each passage in the prompt: its text as the prompt holds it, without its numbered header. */
function promptPassages(system: string): string[] {
  const block = DOCUMENTS.exec(system)?.[1];
  if (block === undefined) return [];
  return block
    .split(/\n\n(?=\[\d+\] )/)
    .map((passage) => passage.slice(passage.indexOf('\n') + 1).trim());
}

/** An answer from a passage: its first sentence of a few words, citing it as [1]. */
function fromDocuments(passage: string): string {
  const sentences = passage
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
  const sentence = sentences.find((one) => one.split(/\s+/).length >= 4) ?? sentences[0] ?? '';
  return `From your documents: ${sentence.replace(/[.!?]+$/, '')} [1].`;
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
