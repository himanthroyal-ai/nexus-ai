import {
  AppError,
  ChatModelError,
  estimateTokens,
  INTERNAL_ERROR_MESSAGE,
  MODELS,
  QUOTA,
  type CallResult,
  type ChatChunk,
  type ChatModel,
  type ChatRequest,
  type EmbeddingModel,
  type ModelInfo,
  type RankedPassage,
  type RecalledMemory,
  type ProviderId,
  type Reservation,
  type Settlement,
} from '@nexus/core';
import type { StreamEvent } from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import type {
  MemoryToSave,
  RunCheckpoint,
  RunStatus,
  SideCall,
  SummaryRecord,
  TurnRecord,
} from '../src/db/system-repo';
import type { ResumedRun } from '../src/db/system-repo';
import type { TurnContext } from '../src/db/turn-repo';
import type { ModelCatalog } from '../src/providers';
import { coordinatorHealth, NO_HEALTH, type HealthSnapshot } from '../src/routing/health';
import type { Retrieval } from '../src/turn/documents';
import type { EventSink } from '../src/turn/events';
import type { ToolStores } from '../src/turn/tools';
import {
  resumeTurn,
  runTurn,
  settleWithin,
  toUserError,
  tryAgainIn,
  type ResumeRequest,
  type TurnDeps,
  type TurnRequest,
} from '../src/turn/turn';
import { USER_ID } from './helpers/auth';
import { resetModelHealth } from './helpers/health';

const CONVERSATION_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TRACE_ID = 'a'.repeat(32);

const REQUEST: TurnRequest = {
  conversationId: CONVERSATION_ID,
  userId: USER_ID,
  accessToken: 'user-token',
  traceId: TRACE_ID,
  action: { kind: 'send', content: 'Is it fast?', parentId: 'a1' },
};

type Item = ChatChunk | Error | 'hang';

/** A model stream that hands out `items` in order; `'hang'` waits until the call is aborted. */
function streamOf(items: readonly Item[], signal: AbortSignal): AsyncIterable<ChatChunk> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ChatChunk>> {
          const item = items[index];
          index += 1;
          if (item === undefined) return Promise.resolve({ done: true, value: undefined });
          if (item instanceof Error) return Promise.reject(item);
          if (item === 'hang') {
            return new Promise((_, reject) => {
              const fail = (): void => {
                reject(new ChatModelError('cancelled', 'The request was aborted'));
              };
              if (signal.aborted) fail();
              else signal.addEventListener('abort', fail, { once: true });
            });
          }
          return Promise.resolve({ done: false, value: item });
        },
      };
    },
  };
}

interface FakeModel extends ChatModel {
  readonly requests: ChatRequest[];
}

/** A model that answers each call with the next script (the last one repeats). */
function fakeModel(model: string, ...scripts: (readonly Item[])[]): FakeModel {
  const requests: ChatRequest[] = [];
  return {
    info: { provider: 'fake', model, contextTokens: 8_000, outputTokens: 2_048 },
    requests,
    stream(request, signal) {
      const script = scripts[Math.min(requests.length, scripts.length - 1)] ?? [];
      requests.push(request);
      return streamOf(script, signal);
    },
  };
}

const text = (value: string): ChatChunk => ({ type: 'text', text: value });
const usage = (inputTokens: number, outputTokens: number): ChatChunk => ({
  type: 'usage',
  inputTokens,
  outputTokens,
});
const stop: ChatChunk = { type: 'finish', reason: 'stop' };

const words = (count: number, word = 'word'): string =>
  Array.from({ length: count }, () => word).join(' ');

function began(overrides: Partial<TurnContext> = {}): TurnContext {
  return {
    user_message_id: 'u2',
    assistant_message_id: 'a2',
    title: 'Rust questions',
    summary: null,
    summary_through_id: null,
    private_context: false,
    timezone: 'Asia/Kolkata',
    thread: [
      { id: 'u1', parent_id: null, role: 'user', content: 'What is Rust?', status: 'complete' },
      {
        id: 'a1',
        parent_id: 'u1',
        role: 'assistant',
        content: 'A systems language.',
        status: 'complete',
      },
      { id: 'u2', parent_id: 'a1', role: 'user', content: 'Is it fast?', status: 'complete' },
    ],
    preferences: {
      custom_instructions: 'Answer like a pirate.',
      response_style: 'concise',
      preferred_language: 'en',
    },
    memories: [],
    ...overrides,
  };
}

/** A registry entry for a fake model: the router ranks it by its tier and quality. */
function entry(name: string, overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id: `scripted:${name}`,
    provider: 'scripted',
    model: name,
    family: name,
    name,
    tier: 'reasoning',
    contextWindow: 8_000,
    answerTokens: 2_048,
    capabilities: ['tools', 'json', 'reasoning'],
    limits: { kind: 'local' },
    qualityPrior: 0.8,
    ...overrides,
  };
}

/** A model the router may choose: `chat` answers, and `side` (or `chat`) does side tasks. */
interface Routed {
  readonly entry: ModelInfo;
  readonly chat: ChatModel;
  readonly side?: ChatModel;
}

interface HarnessOptions {
  readonly finalize?: () => Promise<'saved' | 'already_closed'>;
  /** Models after the first: the router ranks them all. */
  readonly more?: readonly Routed[];
  readonly health?: HealthSnapshot;
  /** Whether the coordinator records each reservation (default true). */
  readonly reserved?: boolean;
  readonly embedder?: EmbeddingModel;
  readonly saveMemories?: () => Promise<{
    added: number;
    reinforced: number;
    superseded: number;
    refused: string[];
  }>;
  /** What saving a run's progress returns (default: the status it was given). */
  readonly checkpoint?: (checkpoint: RunCheckpoint) => Promise<RunStatus>;
  readonly tools?: TurnDeps['tools'];
  /** Changes to the first model's registry entry. */
  readonly entry?: Partial<ModelInfo>;
}

interface Harness {
  readonly deps: TurnDeps;
  readonly finalized: { ownerId: string; assistantId: string; record: TurnRecord }[];
  readonly summaries: { ownerId: string; conversationId: string; summary: SummaryRecord }[];
  readonly titles: { conversationId: string; title: string }[];
  /** Each health report: the calls it carried. */
  readonly reports: CallResult[][];
  /** Each report's settlements: what the calls used. */
  readonly settlements: Settlement[][];
  /** Each call's reservation, as it started. */
  readonly reservations: Reservation[];
  /** What record_usage was given: the title and summary calls. */
  readonly sideCalls: { ownerId: string; traceId: string; calls: SideCall[] }[];
  /** Each pause before a retry, in milliseconds. */
  readonly waits: number[];
  /** What save_memories was given. */
  readonly saved: {
    ownerId: string;
    source: { conversationId: string; messageId: string };
    model: string;
    memories: MemoryToSave[];
    duplicateSimilarity: number;
  }[];
  /** Each agent_checkpoint: a run's progress, as saved. */
  readonly checkpoints: { ownerId: string; runId: string; checkpoint: RunCheckpoint }[];
}

/**
 * One model, `scripted:chat-model`, that answers with `chat` and does side tasks with `side`:
 * with nothing to fall back to, a failure ends the answer. `more` adds models to route between.
 */
function harness(chat: ChatModel, side: ChatModel, options: HarnessOptions = {}): Harness {
  const finalize = options.finalize ?? (() => Promise.resolve('saved' as const));
  const routed: Routed[] = [
    { entry: entry('chat-model', options.entry), chat, side },
    ...(options.more ?? []),
  ];
  const finalized: Harness['finalized'] = [];
  const summaries: Harness['summaries'] = [];
  const titles: Harness['titles'] = [];
  const reports: Harness['reports'] = [];
  const settlements: Harness['settlements'] = [];
  const reservations: Harness['reservations'] = [];
  const sideCalls: Harness['sideCalls'] = [];
  const waits: Harness['waits'] = [];
  const saved: Harness['saved'] = [];
  const checkpoints: Harness['checkpoints'] = [];
  let clock = 1_000;
  return {
    saved,
    checkpoints,
    finalized,
    summaries,
    titles,
    reports,
    settlements,
    reservations,
    sideCalls,
    waits,
    deps: {
      models: {
        models: routed.map((model) => model.entry),
        available: new Set(['scripted']),
        adapter(model, purpose) {
          const found = routed.find((candidate) => candidate.entry.id === model.id);
          if (!found) throw new Error(`${model.id} is not in this test`);
          return purpose === 'side' ? (found.side ?? found.chat) : found.chat;
        },
      },
      health: options.health ?? NO_HEALTH,
      reserveCall(reservation) {
        reservations.push(reservation);
        return Promise.resolve(options.reserved ?? true);
      },
      reportCalls(report) {
        reports.push([...report.calls]);
        settlements.push([...report.settlements]);
        return Promise.resolve();
      },
      wait(ms) {
        waits.push(ms);
        return Promise.resolve();
      },
      random: () => 0.5,
      turns: {
        beginTurn: () => Promise.reject(new Error('not used')),
        beginRegenerate: () => Promise.reject(new Error('not used')),
        setTitleIfEmpty(conversationId, title) {
          titles.push({ conversationId, title });
          return Promise.resolve(true);
        },
        dailyUsage: () => Promise.reject(new Error('not used')),
        matchMemories: () => Promise.reject(new Error('not used')),
        searchDocuments: () => Promise.reject(new Error('not used')),
      },
      system: {
        finalizeTurn(ownerId, assistantId, record) {
          finalized.push({ ownerId, assistantId, record });
          return finalize();
        },
        saveSummary(ownerId, conversationId, summary) {
          summaries.push({ ownerId, conversationId, summary });
          return Promise.resolve();
        },
        recordUsage(ownerId, traceId, calls) {
          sideCalls.push({ ownerId, traceId, calls: [...calls] });
          return Promise.resolve();
        },
        saveMemories(ownerId, source, model, memories, duplicateSimilarity) {
          saved.push({ ownerId, source, model, memories: [...memories], duplicateSimilarity });
          return (
            options.saveMemories?.() ??
            Promise.resolve({ added: memories.length, reinforced: 0, superseded: 0, refused: [] })
          );
        },
        agentCheckpoint(ownerId, runId, checkpoint) {
          checkpoints.push({ ownerId, runId, checkpoint });
          return options.checkpoint?.(checkpoint) ?? Promise.resolve(checkpoint.status);
        },
      },
      tools: options.tools,
      embedder: options.embedder,
      nonce: () => 'n0nce1234567890ab',
      now: () => (clock += 50),
    },
  };
}

/** A sink that records each write; `onSend` sees every event as it is written. */
function recordingSink(onSend: (event: StreamEvent) => void = () => undefined) {
  const writes: StreamEvent[][] = [];
  let open = true;
  const sink: EventSink = {
    get open() {
      return open;
    },
    send(...events) {
      if (!open) return;
      writes.push(events);
      events.forEach(onSend);
    },
    close() {
      open = false;
    },
  };
  return { sink, writes, isClosed: () => !open };
}

const typesOf = (writes: StreamEvent[][]) => writes.map((write) => write.map((e) => e.type));

describe('runTurn', () => {
  it('streams the answer, saves it, then ends with the title, usage and done', async () => {
    const chat = fakeModel('chat-model', [text('Yes, '), text('very fast.'), usage(321, 12), stop]);
    const side = fakeModel('side-model', [text('"Rust performance."')]);
    const { deps, finalized, titles } = harness(chat, side);
    const { sink, writes, isClosed } = recordingSink();

    const result = await runTurn(
      deps,
      REQUEST,
      began({ title: '' }),
      sink,
      new AbortController().signal,
    );

    expect(result.status).toBe('complete');
    // One write per model chunk; the closing events go out together.
    expect(typesOf(writes)).toEqual([['meta'], ['delta'], ['delta'], ['title', 'usage', 'done']]);
    expect(writes[0]?.[0]).toEqual({
      type: 'meta',
      conversationId: CONVERSATION_ID,
      userMessageId: 'u2',
      assistantMessageId: 'a2',
      model: { id: 'scripted:chat-model', provider: 'scripted' },
      traceId: TRACE_ID,
    });
    const end = writes.at(-1) ?? [];
    expect(end[0]).toEqual({ type: 'title', title: 'Rust performance' });
    expect(end[1]).toMatchObject({ type: 'usage', inputTokens: 321, outputTokens: 12 });
    expect(end[2]).toEqual({ type: 'done', status: 'complete' });
    expect(isClosed()).toBe(true);

    expect(finalized).toEqual([
      {
        ownerId: USER_ID,
        assistantId: 'a2',
        record: expect.objectContaining({
          content: 'Yes, very fast.',
          status: 'complete',
          provider: 'scripted',
          model: 'scripted:chat-model',
          inputTokens: 321,
          outputTokens: 12,
          traceId: TRACE_ID,
          outcome: 'ok',
          errorCode: undefined,
        }) as unknown,
      },
    ]);
    expect(titles).toEqual([{ conversationId: CONVERSATION_ID, title: 'Rust performance' }]);
    // The title comes from the conversation's first message.
    expect(JSON.stringify(side.requests[0]?.messages)).toContain('What is Rust?');
    expect(result.followUp).toBeDefined();
    await result.followUp;
  });

  it('sends the system prompt, the instructions, the history and the question', async () => {
    const chat = fakeModel('chat-model', [text('Aye.'), stop]);
    const { deps } = harness(chat, fakeModel('side-model', []));

    await runTurn(deps, REQUEST, began(), recordingSink().sink, new AbortController().signal);

    const sent = chat.requests[0];
    expect(sent?.maxOutputTokens).toBe(2_048);
    expect(sent?.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    const system = sent?.messages[0]?.content ?? '';
    expect(system).toContain('You are NEXUS');
    expect(system).toContain('GMT+5:30'); // the user's time zone
    expect(system).toContain('Keep answers short'); // the concise style
    expect(system).toContain("## The user's instructions\n\nAnswer like a pirate.");
    expect(sent?.messages.slice(1).map((m) => m.content)).toEqual([
      'What is Rust?',
      'A systems language.',
      'Is it fast?',
    ]);
  });

  it('leaves failed and empty answers out, and keeps stopped ones', async () => {
    const chat = fakeModel('chat-model', [text('Ok.'), stop]);
    const { deps } = harness(chat, fakeModel('side-model', []));
    const thread: TurnContext['thread'] = [
      { id: 'u1', parent_id: null, role: 'user', content: 'First', status: 'complete' },
      { id: 'a1', parent_id: 'u1', role: 'assistant', content: '', status: 'error' },
      { id: 'u2', parent_id: 'a1', role: 'user', content: 'Second', status: 'complete' },
      { id: 'a2x', parent_id: 'u2', role: 'assistant', content: 'Half', status: 'cancelled' },
      { id: 'u3', parent_id: 'a2x', role: 'user', content: 'Third', status: 'complete' },
      { id: 'a3', parent_id: 'u3', role: 'assistant', content: 'Lost', status: 'pending' },
      { id: 'u4', parent_id: 'a3', role: 'user', content: 'Fourth', status: 'complete' },
    ];

    await runTurn(
      deps,
      REQUEST,
      began({ thread, user_message_id: 'u4' }),
      recordingSink().sink,
      new AbortController().signal,
    );

    expect(chat.requests[0]?.messages.slice(1).map((m) => m.content)).toEqual([
      'First',
      'Second',
      'Half',
      'Third',
      'Fourth',
    ]);
  });

  it('uses the summary in place of the messages it covers, when they are on this branch', async () => {
    const thread: TurnContext['thread'] = [
      { id: 'u0', parent_id: null, role: 'user', content: 'Old question', status: 'complete' },
      { id: 'a0', parent_id: 'u0', role: 'assistant', content: 'Old answer', status: 'complete' },
      ...began().thread,
    ];
    const summarized = began({
      thread,
      summary: 'The user asked about old things.',
      summary_through_id: 'a0',
    });

    const onBranch = fakeModel('chat-model', [text('Ok.'), stop]);
    await runTurn(
      harness(onBranch, fakeModel('side-model', [])).deps,
      REQUEST,
      summarized,
      recordingSink().sink,
      new AbortController().signal,
    );
    const sent = onBranch.requests[0]?.messages ?? [];
    expect(sent[0]?.content).toContain(
      '## Summary of the conversation so far\n\nThe user asked about old things.',
    );
    expect(sent.map((m) => m.content)).not.toContain('Old question');

    // A summary of another branch does not apply here.
    const offBranch = fakeModel('chat-model', [text('Ok.'), stop]);
    await runTurn(
      harness(offBranch, fakeModel('side-model', [])).deps,
      REQUEST,
      { ...summarized, summary_through_id: 'elsewhere' },
      recordingSink().sink,
      new AbortController().signal,
    );
    const offSent = offBranch.requests[0]?.messages ?? [];
    expect(offSent[0]?.content).not.toContain('Summary of the conversation');
    expect(offSent.map((m) => m.content)).toContain('Old question');
  });

  it('tells the user how long to wait when the model is rate limited, and counts nothing', async () => {
    const limited = new ChatModelError('rate_limited', 'Rate limit reached', {
      status: 429,
      retryAfterMs: 6_200,
    });
    const { deps, finalized } = harness(
      fakeModel('chat-model', [limited]),
      fakeModel('side-model', []),
    );
    const { sink, writes } = recordingSink();

    const result = await runTurn(deps, REQUEST, began(), sink, new AbortController().signal);

    expect(result.status).toBe('error');
    expect(typesOf(writes)).toEqual([['meta'], ['usage', 'error', 'done']]);
    const end = writes.at(-1) ?? [];
    expect(end[0]).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    expect(end[1]).toEqual({
      type: 'error',
      error: {
        code: 'provider_unavailable',
        message: 'The free AI model is busy. Try again in 7 seconds.',
        traceId: TRACE_ID,
        retryable: true,
      },
    });
    expect(end[2]).toEqual({ type: 'done', status: 'error' });
    expect(finalized[0]?.record).toMatchObject({
      content: '',
      status: 'error',
      inputTokens: 0,
      outputTokens: 0,
      outcome: 'rate_limited',
      errorCode: 'provider_unavailable',
    });
  });

  it('saves the part written before a failure, with estimated usage', async () => {
    const cut = new ChatModelError('unavailable', 'The stream ended before the answer did');
    const { deps, finalized } = harness(
      fakeModel('chat-model', [text('Partial answer'), cut]),
      fakeModel('side-model', []),
    );
    const { sink, writes } = recordingSink();

    const result = await runTurn(deps, REQUEST, began(), sink, new AbortController().signal);

    expect(result.status).toBe('error');
    expect(writes.at(-1)?.[1]).toMatchObject({
      type: 'error',
      error: {
        code: 'provider_unavailable',
        message: 'The AI model is unavailable right now. Try again in a moment.',
      },
    });
    const record = finalized[0]?.record;
    expect(record).toMatchObject({ content: 'Partial answer', status: 'error', outcome: 'error' });
    expect(record?.inputTokens).toBeGreaterThan(0);
    expect(record?.outputTokens).toBe(estimateTokens('Partial answer'));
  });

  it('stops when the signal aborts, and saves what was written as cancelled', async () => {
    const controller = new AbortController();
    const { deps, finalized } = harness(
      fakeModel('chat-model', [text('Half an'), 'hang']),
      fakeModel('side-model', []),
    );
    const { sink, writes } = recordingSink((event) => {
      if (event.type === 'delta') controller.abort();
    });

    const result = await runTurn(deps, REQUEST, began(), sink, controller.signal);

    expect(result.status).toBe('cancelled');
    expect(typesOf(writes)).toEqual([['meta'], ['delta'], ['usage', 'done']]);
    expect(writes.at(-1)?.[1]).toEqual({ type: 'done', status: 'cancelled' });
    expect(finalized[0]?.record).toMatchObject({
      content: 'Half an',
      status: 'cancelled',
      outcome: 'ok',
      errorCode: undefined,
    });
  });

  it('reports an answer that could not be saved', async () => {
    for (const finalize of [
      () => Promise.reject(new Error('database down')),
      () => Promise.resolve('already_closed' as const),
    ]) {
      const { deps } = harness(
        fakeModel('chat-model', [text('Done.'), stop]),
        fakeModel('side-model', []),
        { finalize },
      );
      const { sink, writes } = recordingSink();

      const result = await runTurn(deps, REQUEST, began(), sink, new AbortController().signal);

      expect(result.status).toBe('error');
      const end = writes.at(-1) ?? [];
      expect(end[1]).toMatchObject({
        type: 'error',
        error: { code: 'internal', message: 'The answer could not be saved. Please try again.' },
      });
      expect(end[2]).toEqual({ type: 'done', status: 'error' });
    }
  });

  it('names an untitled conversation even when the answer fails', async () => {
    const side = fakeModel('side-model', [text('Title: Speed of Rust'), stop]);
    const { deps, titles } = harness(
      fakeModel('chat-model', [new ChatModelError('timeout', 'No data in time')]),
      side,
    );
    const { sink, writes } = recordingSink();

    await runTurn(deps, REQUEST, began({ title: '' }), sink, new AbortController().signal);

    expect(typesOf(writes).at(-1)).toEqual(['title', 'usage', 'error', 'done']);
    expect(titles).toEqual([{ conversationId: CONVERSATION_ID, title: 'Speed of Rust' }]);
    expect(writes.at(-1)?.[2]).toMatchObject({
      error: { message: 'The AI model took too long to answer. Try again.' },
    });
  });

  it('sends no title when naming fails, or someone renamed the conversation first', async () => {
    const failing = harness(
      fakeModel('chat-model', [text('Hi.'), stop]),
      fakeModel('side-model', [new ChatModelError('unavailable', 'Down')]),
    );
    const failed = recordingSink();
    await runTurn(
      failing.deps,
      REQUEST,
      began({ title: '' }),
      failed.sink,
      new AbortController().signal,
    );
    expect(typesOf(failed.writes).at(-1)).toEqual(['usage', 'done']);

    const renamed = harness(
      fakeModel('chat-model', [text('Hi.'), stop]),
      fakeModel('side-model', [text('A title'), stop]),
    );
    const lost = recordingSink();
    await runTurn(
      {
        ...renamed.deps,
        turns: { ...renamed.deps.turns, setTitleIfEmpty: () => Promise.resolve(false) },
      },
      REQUEST,
      began({ title: '' }),
      lost.sink,
      new AbortController().signal,
    );
    expect(typesOf(lost.writes).at(-1)).toEqual(['usage', 'done']);
  });

  it('folds older turns into the summary after a long exchange', async () => {
    const long = (id: string, parent: string | null, role: 'user' | 'assistant') => ({
      id,
      parent_id: parent,
      role,
      content: words(600, role === 'user' ? 'question' : 'answer'),
      status: 'complete',
    });
    const thread: TurnContext['thread'] = [
      long('u1', null, 'user'),
      long('a1', 'u1', 'assistant'),
      long('u2', 'a1', 'user'),
      long('a2', 'u2', 'assistant'),
      long('u3', 'a2', 'user'),
      long('a3', 'u3', 'assistant'),
      { id: 'u4', parent_id: 'a3', role: 'user', content: 'And now?', status: 'complete' },
    ];
    const side = fakeModel('side-model', [text('  The user asked many questions.  '), stop]);
    const { deps, summaries } = harness(fakeModel('chat-model', [text('Now this.'), stop]), side);

    const result = await runTurn(
      deps,
      REQUEST,
      began({ thread, user_message_id: 'u4', assistant_message_id: 'a4' }),
      recordingSink().sink,
      new AbortController().signal,
    );
    await result.followUp;

    // The oldest two turns are folded; the last two stay word for word.
    expect(summaries).toEqual([
      {
        ownerId: USER_ID,
        conversationId: CONVERSATION_ID,
        summary: {
          text: 'The user asked many questions.',
          throughId: 'a2',
          tokens: estimateTokens('The user asked many questions.'),
        },
      },
    ]);
    const prompt = side.requests[0]?.messages[1]?.content ?? '';
    expect(prompt).toContain('Summary so far:\n(none)');
    expect(prompt).toContain('User: question question');
  });

  it('does not summarize a short conversation', async () => {
    const side = fakeModel('side-model', []);
    const { deps, summaries } = harness(fakeModel('chat-model', [text('Short.'), stop]), side);

    const result = await runTurn(
      deps,
      REQUEST,
      began(),
      recordingSink().sink,
      new AbortController().signal,
    );
    await result.followUp;

    expect(summaries).toEqual([]);
    expect(side.requests).toEqual([]);
  });
});

describe('runTurn: choosing and replacing models', () => {
  const outage = () => new ChatModelError('unavailable', 'Upstream 503', { status: 503 });
  const backup = (name: string, ...scripts: (readonly Item[])[]): Routed => ({
    entry: entry(name, { tier: 'balanced', qualityPrior: 0.6 }),
    chat: fakeModel(name, ...scripts),
  });
  const answered = (name: string): Routed => backup(name, [text('From the backup.'), stop]);
  const run = (deps: TurnDeps, context: TurnContext = began(), signal?: AbortSignal) => {
    const recorded = recordingSink();
    const done = runTurn(
      deps,
      REQUEST,
      context,
      recorded.sink,
      signal ?? new AbortController().signal,
    );
    return { ...recorded, done };
  };

  it('retries a model that failed before its first word, then falls back to the next', async () => {
    const first = fakeModel('chat-model', [outage()]);
    const second = answered('backup');
    const { deps, finalized, reports, waits } = harness(first, fakeModel('side-model', []), {
      more: [second],
    });
    const { writes, done } = run(deps);
    const result = await done;
    await result.followUp;

    expect(result.status).toBe('complete');
    expect(first.requests).toHaveLength(2);
    // Half to one and a half times 500 ms: with a random 0.5, exactly 500.
    expect(waits).toEqual([500]);
    expect(typesOf(writes)).toEqual([['meta'], ['fallback'], ['delta'], ['usage', 'done']]);
    expect(writes[0]?.[0]).toMatchObject({ model: { id: 'scripted:chat-model' } });
    expect(writes[1]?.[0]).toEqual({
      type: 'fallback',
      model: { id: 'scripted:backup', provider: 'scripted' },
      from: 'scripted:chat-model',
      reason: 'unavailable',
    });
    expect(finalized[0]?.record).toMatchObject({
      content: 'From the backup.',
      status: 'complete',
      provider: 'scripted',
      model: 'scripted:backup',
      outcome: 'fallback',
      fallbackFrom: 'scripted:chat-model',
      // Kept on the answer, so a reload shows what the stream showed.
      fallbackNotice: { from: 'scripted:chat-model', reason: 'unavailable' },
      failedCalls: [
        { provider: 'scripted', model: 'scripted:chat-model', outcome: 'error' },
        { provider: 'scripted', model: 'scripted:chat-model', outcome: 'error' },
      ],
    });
    expect(reports.flat().map((call) => [call.model, call.outcome])).toEqual([
      ['scripted:chat-model', 'failed'],
      ['scripted:chat-model', 'failed'],
      ['scripted:backup', 'ok'],
    ]);
  });

  it('moves on at once from a rate limit, and reports how long the provider asked to wait', async () => {
    const limited = new ChatModelError('rate_limited', 'Slow down', { retryAfterMs: 7_000 });
    const first = fakeModel('chat-model', [limited]);
    const { deps, finalized, reports, waits } = harness(first, fakeModel('side-model', []), {
      more: [answered('backup')],
    });
    const { writes, done } = run(deps);
    await (
      await done
    ).followUp;

    expect(first.requests).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(writes[1]?.[0]).toMatchObject({ type: 'fallback', reason: 'rate_limited' });
    expect(finalized[0]?.record.failedCalls).toEqual([
      expect.objectContaining({ outcome: 'rate_limited' }),
    ]);
    expect(reports.flat()[0]).toMatchObject({
      model: 'scripted:chat-model',
      outcome: 'rate_limited',
      retryAfterMs: 7_000,
    });
  });

  it('moves on at once from a timeout: its time is already spent', async () => {
    const first = fakeModel('chat-model', [new ChatModelError('timeout', 'No data in time')]);
    const { deps, finalized } = harness(first, fakeModel('side-model', []), {
      more: [answered('backup')],
    });
    const { writes, done } = run(deps);
    await done;

    expect(first.requests).toHaveLength(1);
    expect(writes[1]?.[0]).toMatchObject({ type: 'fallback', reason: 'timeout' });
    expect(finalized[0]?.record.failedCalls).toEqual([
      expect.objectContaining({ outcome: 'timeout' }),
    ]);
  });

  it('never swaps models after the first word: the user gets what was written, and an error', async () => {
    const second = answered('backup');
    const { deps, finalized } = harness(
      fakeModel('chat-model', [text('Half an'), outage()]),
      fakeModel('side-model', []),
      { more: [second] },
    );
    const { writes, done } = run(deps);
    const result = await done;

    expect(result.status).toBe('error');
    expect(typesOf(writes)).toEqual([['meta'], ['delta'], ['usage', 'error', 'done']]);
    expect(second.chat).toMatchObject({ requests: [] });
    expect(finalized[0]?.record).toMatchObject({
      content: 'Half an',
      model: 'scripted:chat-model',
      outcome: 'error',
      fallbackFrom: undefined,
      fallbackNotice: undefined,
    });
  });

  it('stops for good when the user stops during the pause before a retry', async () => {
    const controller = new AbortController();
    const first = fakeModel('chat-model', [outage()]);
    const second = answered('backup');
    const { deps, finalized } = harness(first, fakeModel('side-model', []), { more: [second] });
    const stopping: TurnDeps = {
      ...deps,
      wait: () => {
        controller.abort();
        return Promise.reject(new ChatModelError('cancelled', 'Stopped'));
      },
    };
    const { writes, done } = run(stopping, began(), controller.signal);
    const result = await done;

    expect(result.status).toBe('cancelled');
    expect(first.requests).toHaveLength(1);
    expect(second.chat).toMatchObject({ requests: [] });
    expect(writes.at(-1)).toContainEqual({ type: 'done', status: 'cancelled' });
    expect(finalized[0]?.record).toMatchObject({ status: 'cancelled', content: '' });
  });

  it('makes at most four calls for one answer, and then tells the user', async () => {
    const models = ['b', 'c', 'd'].map((name) => backup(name, [outage()]));
    const { deps, finalized } = harness(
      fakeModel('chat-model', [outage()]),
      fakeModel('side-model', []),
      { more: models },
    );
    const { writes, done } = run(deps);
    const result = await done;

    expect(result.status).toBe('error');
    const called = [deps.models.models[0], ...models.map((model) => model.entry)].map((model) =>
      model ? (deps.models.adapter(model, 'chat') as FakeModel).requests.length : 0,
    );
    expect(called).toEqual([2, 2, 0, 0]);
    expect(writes.at(-1)?.[1]).toMatchObject({
      type: 'error',
      error: { message: 'The AI model is unavailable right now. Try again in a moment.' },
    });
    expect(finalized[0]?.record.failedCalls).toHaveLength(3);
  });

  it('starts no call 45 seconds or more after the turn began', async () => {
    const second = answered('backup');
    const { deps } = harness(
      fakeModel('chat-model', [new ChatModelError('timeout', 'No data in time')]),
      fakeModel('side-model', []),
      { more: [second] },
    );
    let clock = 0;
    const slow: TurnDeps = { ...deps, now: () => (clock += 15_000) };
    const { done } = run(slow);

    expect((await done).status).toBe('error');
    expect(second.chat).toMatchObject({ requests: [] });
  });

  it('answers with the model the user chose for the conversation, or by default', async () => {
    for (const choice of [
      { model_preference: 'scripted:backup' },
      { preferences: { default_model: 'scripted:backup' } },
    ]) {
      const { deps } = harness(fakeModel('chat-model', [text('No.'), stop]), fakeModel('s', []), {
        more: [answered('backup')],
      });
      const { writes, done } = run(deps, began(choice));
      await done;
      expect(writes[0]?.[0]).toMatchObject({ model: { id: 'scripted:backup' } });
    }
  });

  it('lets a conversation set to Auto override a chosen default', async () => {
    const { deps } = harness(fakeModel('chat-model', [text('Yes.'), stop]), fakeModel('s', []), {
      more: [answered('backup')],
    });
    const { writes, done } = run(
      deps,
      began({ model_preference: 'auto', preferences: { default_model: 'scripted:backup' } }),
    );
    await done;
    expect(writes[0]?.[0]).toMatchObject({ model: { id: 'scripted:chat-model' } });
  });

  it('says so when the chosen model cannot answer, before any word', async () => {
    const { deps, finalized } = harness(
      fakeModel('chat-model', [text('Yes.'), stop]),
      fakeModel('s', []),
    );
    const { writes, done } = run(deps, began({ model_preference: 'groq:retired-model' }));
    await done;

    expect(typesOf(writes).slice(0, 2)).toEqual([['meta'], ['fallback']]);
    expect(writes[1]?.[0]).toEqual({
      type: 'fallback',
      model: { id: 'scripted:chat-model', provider: 'scripted' },
      from: 'groq:retired-model',
      reason: 'unavailable',
    });
    // No call failed, but the user was told: the answer keeps the notice.
    expect(finalized[0]?.record).toMatchObject({
      outcome: 'ok',
      fallbackFrom: undefined,
      fallbackNotice: { from: 'groq:retired-model', reason: 'unavailable' },
    });
  });

  it('leaves out a model whose circuit breaker is open', async () => {
    const first = fakeModel('chat-model', [text('Never.'), stop]);
    const health: HealthSnapshot = {
      health: new Map([['scripted:chat-model', { breaker: 'open' as const }]]),
      quota: new Map(),
      capacityLeft: 1,
    };
    const { deps } = harness(first, fakeModel('s', []), { more: [answered('backup')], health });
    const { writes, done } = run(deps);
    await done;

    expect(writes[0]?.[0]).toMatchObject({ model: { id: 'scripted:backup' } });
    expect(first.requests).toEqual([]);
  });

  it('ends with a plain error, and records no model, when no model can answer', async () => {
    const health: HealthSnapshot = {
      health: new Map([['scripted:chat-model', { breaker: 'open' as const }]]),
      quota: new Map(),
      capacityLeft: 1,
    };
    const { deps, finalized } = harness(fakeModel('chat-model', []), fakeModel('s', []), {
      health,
    });
    const { writes, done } = run(deps);
    expect((await done).status).toBe('error');

    expect(writes[0]?.[0]).toMatchObject({ type: 'meta' });
    expect(writes[0]?.[0]).not.toHaveProperty('model');
    expect(writes.at(-1)?.[1]).toMatchObject({
      type: 'error',
      error: {
        code: 'provider_unavailable',
        message: 'The AI models are unavailable right now. Try again in a moment.',
      },
    });
    expect(finalized[0]?.record).toMatchObject({ provider: undefined, model: undefined });
  });

  it('offers a training-tier model only with consent, from where it is allowed', async () => {
    const trains = {
      entry: entry('trains', { provider: 'gemini', id: 'gemini:trains', qualityPrior: 1 }),
      chat: fakeModel('trains', [text('Trained.'), stop]),
    };
    const firstModelFor = async (country: string, consent: boolean) => {
      const { deps } = harness(fakeModel('chat-model', [text('Hi.'), stop]), fakeModel('s', []), {
        more: [trains],
      });
      const withGemini: TurnDeps = {
        ...deps,
        models: { ...deps.models, available: new Set(['scripted', 'gemini']) },
      };
      const recorded = recordingSink();
      await runTurn(
        withGemini,
        { ...REQUEST, country },
        began({ preferences: { allow_training_providers: consent } }),
        recorded.sink,
        new AbortController().signal,
      );
      return (recorded.writes[0]?.[0] as { model?: { id: string } }).model?.id;
    };

    expect(await firstModelFor('IN', false)).toBe('scripted:chat-model');
    expect(await firstModelFor('DE', true)).toBe('scripted:chat-model');
    // With consent, from India, it may serve; it still ranks a little lower than its score.
    const route = await firstModelFor('IN', true);
    expect(['gemini:trains', 'scripted:chat-model']).toContain(route);
  });

  it('names the conversation with the next side model when the first one fails', async () => {
    const fast = {
      entry: entry('fast', { tier: 'fast' }),
      chat: fakeModel('fast', [text('No.'), stop]),
      side: fakeModel('fast-side', [outage()]),
    };
    const side = fakeModel('side-model', [text('A good title'), stop]);
    const { deps, titles, reports } = harness(fakeModel('chat-model', [text('Hi.'), stop]), side, {
      more: [fast],
    });
    const { done } = run(deps, began({ title: '' }));
    await (
      await done
    ).followUp;

    expect(fast.side.requests).toHaveLength(1);
    expect(titles).toEqual([{ conversationId: CONVERSATION_ID, title: 'A good title' }]);
    expect(reports.flat()).toContainEqual(
      expect.objectContaining({ model: 'scripted:fast', outcome: 'failed' }),
    );
  });

  it('reports nothing of a model that refused the request as invalid', async () => {
    const invalid = new ChatModelError('invalid_request', 'Bad field', { status: 400 });
    const { deps, reports } = harness(fakeModel('chat-model', [invalid]), fakeModel('s', []), {
      more: [answered('backup')],
    });
    const { done } = run(deps);
    await (
      await done
    ).followUp;

    expect(reports.flat().map((call) => call.model)).toEqual(['scripted:backup']);
  });
});

describe('runTurn: free quota', () => {
  const outage = () => new ChatModelError('unavailable', 'Upstream 503', { status: 503 });
  const run = async (deps: TurnDeps, context: TurnContext = began()) => {
    const recorded = recordingSink();
    const result = await runTurn(
      deps,
      REQUEST,
      context,
      recorded.sink,
      new AbortController().signal,
    );
    await result.followUp;
    return recorded.writes.flat();
  };

  it('reserves each call as it starts, and settles it with what the provider reported', async () => {
    const chat = fakeModel('chat-model', [text('Fast.'), usage(120, 7), stop]);
    const { deps, reservations, settlements } = harness(chat, fakeModel('s', []));
    await run(deps);

    const [reserved] = reservations;
    expect(reservations).toHaveLength(1);
    expect(reserved).toMatchObject({
      id: `${TRACE_ID}:0`,
      model: 'scripted:chat-model',
      outputTokens: 2_048,
    });
    // The prompt as estimated, and the answer's whole reserve.
    expect(reserved?.inputTokens).toBeGreaterThan(0);
    expect(settlements.flat()).toEqual([
      {
        ...reserved,
        inputTokens: 120,
        outputTokens: 7,
        reserved: { inputTokens: reserved?.inputTokens, outputTokens: 2_048 },
      },
    ]);
  });

  it('settles a call that wrote nothing at nothing, and a lost reservation as such', async () => {
    const { deps, reservations, settlements } = harness(
      fakeModel('chat-model', [outage()]),
      fakeModel('s', []),
      {
        more: [
          {
            entry: entry('backup', { tier: 'balanced', qualityPrior: 0.6 }),
            chat: fakeModel('backup', [text('From the backup.'), stop]),
          },
        ],
        reserved: false,
      },
    );
    await run(deps);

    // The outage, its retry, then the backup, which reported no usage: its text is estimated.
    expect(reservations.map((reservation) => reservation.id)).toEqual(
      [0, 1, 2].map((n) => `${TRACE_ID}:${String(n)}`),
    );
    const [first, retry, backup] = reservations;
    expect(settlements.flat()).toEqual([
      { ...first, inputTokens: 0, outputTokens: 0 },
      { ...retry, inputTokens: 0, outputTokens: 0 },
      { ...backup, outputTokens: estimateTokens('From the backup.') },
    ]);
  });

  it('records what the title cost, apart from the answer', async () => {
    const chat = fakeModel('chat-model', [text('Yes.'), stop]);
    const side = fakeModel('side-model', [text('Rust speed'), usage(80, 4), stop]);
    const { deps, sideCalls, reservations } = harness(chat, side);
    await run(deps, began({ title: '' }));

    expect(sideCalls).toEqual([
      {
        ownerId: USER_ID,
        traceId: TRACE_ID,
        calls: [
          {
            purpose: 'title',
            provider: 'scripted',
            model: 'scripted:chat-model',
            inputTokens: 80,
            outputTokens: 4,
            latencyMs: expect.any(Number) as unknown,
            outcome: 'ok',
          },
        ],
      },
    ]);
    // The title's call reserved what it might use too, with its own small answer reserve.
    expect(reservations).toHaveLength(2);
    expect(
      reservations.map((reservation) => reservation.outputTokens).sort((a, b) => a - b),
    ).toEqual([256, 2_048]);
  });

  it('records a failed title call as an error that used nothing', async () => {
    const { deps, sideCalls, titles } = harness(
      fakeModel('chat-model', [text('Yes.'), stop]),
      fakeModel('side-model', [outage()]),
    );
    await run(deps, began({ title: '' }));

    expect(titles).toEqual([]);
    expect(sideCalls[0]?.calls).toEqual([
      expect.objectContaining({
        purpose: 'title',
        inputTokens: 0,
        outputTokens: 0,
        outcome: 'error',
      }),
    ]);
  });

  it('says when to try again once every model has used its free quota', async () => {
    const used = (quota: HealthSnapshot['quota']): HealthSnapshot => ({
      health: new Map(),
      quota,
      capacityLeft: 0,
    });
    const errorOf = async (health: HealthSnapshot) => {
      const { deps } = harness(fakeModel('chat-model', [text('Never.')]), fakeModel('s', []), {
        health,
      });
      return (await run(deps)).find((event) => event.type === 'error');
    };

    // For the day: the harness's clock starts at one second.
    const day = used(
      new Map([['scripted:chat-model', { headroom: 0, exhaustedUntil: 3 * QUOTA.hourMs }]]),
    );
    expect(await errorOf(day)).toMatchObject({
      error: {
        code: 'provider_unavailable',
        message:
          'The free AI models have reached their limits for now. Try again in about 3 hours.',
      },
    });
    // For this minute only.
    const minute = used(
      new Map([['scripted:chat-model', { headroom: 0.9, tokensLeftThisMinute: 10 }]]),
    );
    expect(await errorOf(minute)).toMatchObject({
      error: {
        message: 'The free AI models have reached their limits for now. Try again in a minute.',
      },
    });
  });

  it('moves to the provider with quota left, then says when to try again once none has', async () => {
    await resetModelHealth();
    const store = coordinatorHealth(env);
    const find = (id: string): ModelInfo => {
      const found = MODELS.find((candidate) => candidate.id === id);
      if (!found) throw new Error(`No model ${id}`);
      return found;
    };
    const groq = find('groq:openai/gpt-oss-120b');
    const workersAi = find('workers-ai:@cf/openai/gpt-oss-120b');
    const groqChat = fakeModel('groq', [text('From Groq.'), stop]);
    const workersChat = fakeModel('workers-ai', [text('From Workers AI.'), usage(900, 5), stop]);
    const catalog: ModelCatalog = {
      models: [groq, workersAi],
      available: new Set<ProviderId>(['groq', 'workers-ai']),
      adapter: (model) => (model.provider === 'groq' ? groqChat : workersChat),
    };
    const turn = async () => {
      const snapshot = await store.snapshot(TRACE_ID, catalog.available);
      const deps: TurnDeps = {
        ...harness(groqChat, groqChat).deps,
        models: catalog,
        health: snapshot,
        reserveCall: (reservation) => store.reserve(reservation, TRACE_ID),
        reportCalls: (report) => store.report(report, TRACE_ID),
        now: () => Date.now(),
      };
      return { snapshot, events: await run(deps) };
    };
    const reserve = (model: ModelInfo, inputTokens: number, at = Date.now()) =>
      store.reserve(
        { id: `${model.id}:${String(at)}`, model: model.id, at, inputTokens, outputTokens: 0 },
        TRACE_ID,
      );

    // Groq's larger model has used all of its tokens for the day: Workers AI answers.
    await reserve(groq, 200_000, Date.now() - 2 * QUOTA.hourMs);
    const first = await turn();
    expect(first.snapshot.quota.get(groq.id)?.headroom).toBe(0);
    expect(first.events[0]).toMatchObject({ type: 'meta', model: { id: workersAi.id } });
    expect(first.events.at(-1)).toEqual({ type: 'done', status: 'complete' });
    expect(groqChat.requests).toEqual([]);

    // Then Workers AI's neurons for the day are gone too: nothing can answer until one frees.
    await reserve(workersAi, 300_000);
    const second = await turn();
    expect(second.snapshot.capacityLeft).toBeLessThan(0.5);
    expect(second.events.find((event) => event.type === 'error')).toMatchObject({
      error: {
        code: 'provider_unavailable',
        message: expect.stringMatching(
          /^The free AI models have reached their limits for now\. Try again in about \d+ (minutes|hours?)\.$/,
        ) as unknown,
      },
    });
    expect(groqChat.requests).toEqual([]);
    expect(workersChat.requests).toHaveLength(1);
  });
});

/** A memory found for the message. */
const recalled = (
  fields: Partial<RecalledMemory> & Pick<RecalledMemory, 'id' | 'content'>,
): RecalledMemory => ({
  kind: 'fact',
  importance: 0.8,
  pinned: false,
  standing: false,
  similarity: 0.8,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastAccessedAt: null,
  ...fields,
});

describe('runTurn: memory', () => {
  const MEMORIES = [
    recalled({
      id: 'mem-pref',
      kind: 'preference',
      standing: true,
      similarity: 0.4,
      content: 'Prefers metric units',
    }),
    recalled({ id: 'mem-dog', similarity: 0.8, content: 'Has a dog named Bruno' }),
    recalled({ id: 'mem-far', similarity: 0.5, content: 'Works as a nurse' }),
  ];

  /** An embedder that records what it was given. */
  function fakeEmbedder() {
    const calls: { texts: string[]; purpose: string }[] = [];
    const embedder: EmbeddingModel = {
      id: 'test-embedding@512',
      provider: 'scripted',
      dimensions: 3,
      embed(texts, purpose) {
        calls.push({ texts: [...texts], purpose });
        return Promise.resolve({
          vectors: texts.map((_, index) => [index, 1, 0]),
          tokens: 5 * texts.length,
          neurons: 0,
        });
      },
    };
    return { embedder, calls };
  }

  /** The thread with `content` as the message to answer. */
  const asking = (content: string): TurnContext['thread'] => [
    ...began().thread.slice(0, -1),
    { id: 'u2', parent_id: 'a1', role: 'user', content, status: 'complete' },
  ];

  const extraction = (memories: unknown[]) => [text(JSON.stringify({ memories })), stop];

  const play = async (deps: TurnDeps, context: TurnContext, request: TurnRequest = REQUEST) => {
    const recorded = recordingSink();
    const result = await runTurn(
      deps,
      request,
      context,
      recorded.sink,
      new AbortController().signal,
    );
    await result.followUp;
    return { result, writes: recorded.writes };
  };

  it('puts the memories about the message into the prompt, and shows which it used', async () => {
    const chat = fakeModel('chat-model', [text('Bruno will love it.'), stop]);
    const { deps, finalized } = harness(chat, fakeModel('side', []));

    const { writes } = await play(deps, began({ memories: MEMORIES }));

    const system = chat.requests[0]?.messages[0]?.content ?? '';
    expect(system).toContain(
      [
        '<<memories:n0nce1234567890ab>>',
        '- (fact) Has a dog named Bruno',
        '- (preference) Prefers metric units',
        '<</memories:n0nce1234567890ab>>',
      ].join('\n'),
    );
    expect(system).not.toContain('Works as a nurse');
    expect(finalized[0]?.record.memoryIds).toEqual(['mem-dog', 'mem-pref']);
    const end = writes.at(-1) ?? [];
    expect(end.map((event) => event.type)).toEqual(['memories', 'usage', 'done']);
    expect(end[0]).toEqual({
      type: 'memories',
      memories: [
        { id: 'mem-dog', kind: 'fact', content: 'Has a dog named Bruno' },
        { id: 'mem-pref', kind: 'preference', content: 'Prefers metric units' },
      ],
    });
  });

  it('uses no memories when memory is off, or when no answer was written', async () => {
    const chat = fakeModel('chat-model', [text('Sure.'), stop]);
    const off = harness(chat, fakeModel('side', []));
    const { writes } = await play(
      off.deps,
      began({ memories: MEMORIES, preferences: { memory_enabled: false } }),
    );
    expect(chat.requests[0]?.messages[0]?.content).not.toContain('<<memories:');
    expect(off.finalized[0]?.record.memoryIds).toEqual([]);
    expect(writes.flat().some((event) => event.type === 'memories')).toBe(false);

    const failing = harness(
      fakeModel('chat-model', [new ChatModelError('unavailable', 'Down')]),
      fakeModel('side', []),
    );
    const failed = await play(failing.deps, began({ memories: MEMORIES }));
    expect(failing.finalized[0]?.record.memoryIds).toEqual([]);
    expect(failed.writes.flat().some((event) => event.type === 'memories')).toBe(false);
  });

  it('never sends a prompt with memories to a provider that may train on it', async () => {
    const firstModel = async (memories: RecalledMemory[]) => {
      const trains = {
        entry: entry('trains', { provider: 'gemini', id: 'gemini:trains', qualityPrior: 1 }),
        chat: fakeModel('trains', [text('Trained.'), stop]),
      };
      const { deps } = harness(fakeModel('chat-model', [text('Hi.'), stop]), fakeModel('s', []), {
        more: [trains],
      });
      const withGemini: TurnDeps = {
        ...deps,
        models: { ...deps.models, available: new Set(['scripted', 'gemini']) },
      };
      const { writes } = await play(
        withGemini,
        began({
          memories,
          preferences: { allow_training_providers: true, default_model: 'gemini:trains' },
        }),
        { ...REQUEST, country: 'IN' },
      );
      const events = writes.flat();
      const meta = events.find((event) => event.type === 'meta');
      const fallback = events.find((event) => event.type === 'fallback');
      return {
        model: meta?.type === 'meta' ? meta.model?.id : undefined,
        reason: fallback?.type === 'fallback' ? fallback.reason : undefined,
      };
    };

    expect(await firstModel([])).toEqual({ model: 'gemini:trains', reason: undefined });
    expect(await firstModel(MEMORIES)).toEqual({
      model: 'scripted:chat-model',
      reason: 'private_context',
    });
  });

  it('remembers what a new message says about the user, after the answer', async () => {
    const side = fakeModel(
      'side',
      extraction([
        {
          action: 'add',
          kind: 'preference',
          content: 'Prefers metric units',
          importance: 0.7,
          confidence: 0.9,
        },
      ]),
    );
    const { embedder, calls } = fakeEmbedder();
    const { deps, saved, sideCalls } = harness(
      fakeModel('chat-model', [text('Noted.'), stop]),
      side,
      {
        embedder,
      },
    );
    const query = {
      vector: [1, 0, 0],
      model: embedder.id,
      call: {
        purpose: 'embed' as const,
        provider: 'scripted',
        model: embedder.id,
        inputTokens: 9,
        outputTokens: 0,
        latencyMs: 12,
        outcome: 'ok' as const,
      },
    };

    await play(
      { ...deps, queryEmbedding: query },
      began({ thread: asking('Remember that I prefer metric units') }),
    );

    const [request] = side.requests;
    expect(request?.messages[0]?.content.startsWith("You keep a user's long-term memory")).toBe(
      true,
    );
    expect(request?.messages[1]?.content).toContain(
      '<<message:n0nce1234567890ab>>\nRemember that I prefer metric units\n',
    );
    expect(calls).toEqual([{ texts: ['Prefers metric units'], purpose: 'document' }]);
    expect(saved).toEqual([
      {
        ownerId: USER_ID,
        source: { conversationId: CONVERSATION_ID, messageId: 'u2' },
        model: 'test-embedding@512',
        memories: [
          {
            action: 'add',
            targetId: undefined,
            kind: 'preference',
            content: 'Prefers metric units',
            importance: 0.7,
            confidence: 0.9,
            vector: [0, 1, 0],
          },
        ],
        duplicateSimilarity: 0.98,
      },
    ]);
    // The query's embedding, the extraction and the new memory's embedding are all recorded.
    expect(sideCalls[0]?.calls.map((call) => call.purpose)).toEqual([
      'embed',
      'memory_extract',
      'embed',
    ]);
  });

  it('makes no extra call for a message with nothing lasting in it', async () => {
    const side = fakeModel('side', extraction([]));
    const { embedder, calls } = fakeEmbedder();
    const { deps, saved } = harness(fakeModel('chat-model', [text('Yes.'), stop]), side, {
      embedder,
    });

    await play(deps, began());

    expect(side.requests).toEqual([]);
    expect(calls).toEqual([]);
    expect(saved).toEqual([]);
  });

  it.each([
    ['memory is off', { preferences: { memory_enabled: false } }, REQUEST, true],
    ['remembering is off', { preferences: { memory_auto_extract: false } }, REQUEST, true],
    [
      'the answer was regenerated',
      {},
      { ...REQUEST, action: { kind: 'regenerate' as const, assistantId: 'a1' } },
      true,
    ],
    ['no answer could be written', {}, REQUEST, false],
  ])('remembers nothing when %s', async (_case, overrides, request, answers) => {
    const side = fakeModel(
      'side',
      extraction([
        { action: 'add', kind: 'fact', content: 'Likes tea', importance: 0.5, confidence: 0.9 },
      ]),
    );
    const { embedder } = fakeEmbedder();
    const chat = fakeModel('chat-model', [
      answers ? text('Noted.') : new ChatModelError('unavailable', 'Down'),
      stop,
    ]);
    const { deps, saved } = harness(chat, side, { embedder });

    await play(
      deps,
      began({ thread: asking('Remember that I like tea'), ...(overrides as Partial<TurnContext>) }),
      request,
    );

    expect(side.requests).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('shows the model the saved memories most like the message, and saves an update', async () => {
    const side = fakeModel(
      'side',
      extraction([
        {
          action: 'update',
          id: 'm1',
          kind: 'fact',
          content: 'Lives in Mumbai',
          importance: 0.8,
          confidence: 0.95,
        },
      ]),
    );
    const { embedder } = fakeEmbedder();
    const { deps, saved } = harness(fakeModel('chat-model', [text('Got it.'), stop]), side, {
      embedder,
    });

    await play(
      deps,
      began({
        thread: asking('I live in Mumbai now'),
        memories: [recalled({ id: 'mem-city', content: 'Lives in Pune', similarity: 0.85 })],
      }),
    );

    expect(side.requests[0]?.messages[1]?.content).toContain('[m1] (fact) Lives in Pune');
    expect(saved[0]?.memories).toEqual([
      expect.objectContaining({
        action: 'update',
        targetId: 'mem-city',
        content: 'Lives in Mumbai',
      }),
    ]);
  });

  it('only logs a reply it cannot read, or a failed save', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { embedder } = fakeEmbedder();

    const unreadable = harness(
      fakeModel('chat-model', [text('Noted.'), stop]),
      fakeModel('side', [text('Sure, I will remember that!'), stop]),
      { embedder },
    );
    const first = await play(
      unreadable.deps,
      began({ thread: asking('Remember that I like tea') }),
    );
    expect(first.result.status).toBe('complete');
    expect(unreadable.saved).toEqual([]);

    const failing = harness(
      fakeModel('chat-model', [text('Noted.'), stop]),
      fakeModel(
        'side',
        extraction([
          { action: 'add', kind: 'fact', content: 'Likes tea', importance: 0.5, confidence: 0.9 },
        ]),
      ),
      { embedder, saveMemories: () => Promise.reject(new Error('database down')) },
    );
    const second = await play(failing.deps, began({ thread: asking('Remember that I like tea') }));
    expect(second.result.status).toBe('complete');

    const logged = warn.mock.calls.map((call) => JSON.stringify(call[0]));
    expect(logged.some((line) => line.includes('memory_reply_unreadable'))).toBe(true);
    expect(logged.some((line) => line.includes('memory_failed'))).toBe(true);
    // Never the memories' text.
    expect(logged.some((line) => line.includes('tea'))).toBe(false);
  });
});

describe('runTurn: answers from documents', () => {
  const NONCE = 'n0nce1234567890ab';
  const passage = (overrides: Partial<RankedPassage> = {}): RankedPassage => ({
    chunkId: 'chunk-hours',
    documentId: 'doc-handbook',
    documentTitle: 'Handbook',
    mimeType: 'application/pdf',
    language: 'en',
    ordinal: 0,
    content: 'The library opens at 9 am on weekdays.',
    headingPath: 'Hours',
    pageStart: 2,
    pageEnd: 2,
    flagged: false,
    similarity: 0.8,
    rerankScore: 0.9,
    ...overrides,
  });
  const RERANK: SideCall = {
    purpose: 'rerank',
    provider: 'workers-ai',
    model: 'bge-reranker-base',
    inputTokens: 3_584,
    outputTokens: 0,
    latencyMs: 450,
    outcome: 'ok',
  };
  const found = (passages: RankedPassage[]): Retrieval => ({
    outcome: passages.length > 0 ? 'found' : 'nothing_relevant',
    passages,
    found: Math.max(passages.length, 3),
    call: RERANK,
  });

  const play = async (deps: TurnDeps, context: TurnContext = began()) => {
    const recorded = recordingSink();
    const result = await runTurn(
      deps,
      REQUEST,
      context,
      recorded.sink,
      new AbortController().signal,
    );
    await result.followUp;
    return recorded.writes;
  };

  it('puts the passages in the prompt as data, and checks and saves what it cites', async () => {
    const chat = fakeModel('chat-model', [text('It opens at 9 am on weekdays [1].'), stop]);
    const { deps, finalized, sideCalls } = harness(chat, fakeModel('side', []));
    const second = passage({
      chunkId: 'chunk-fees',
      documentId: 'doc-fees',
      documentTitle: 'Fees.txt',
      mimeType: 'text/plain',
      content: 'Late returns cost 10 rupees a day.',
      headingPath: null,
      pageStart: null,
      pageEnd: null,
    });

    const writes = await play(
      { ...deps, documents: found([passage(), second]) },
      began({ memories: [recalled({ id: 'mem-dog', content: 'Has a dog named Bruno' })] }),
    );

    const system = chat.requests[0]?.messages[0]?.content ?? '';
    expect(system).toContain(
      [
        `<<documents:${NONCE}>>`,
        '[1] Handbook · PDF, page 2 · Hours',
        'The library opens at 9 am on weekdays.',
        '',
        '[2] Fees.txt · Text',
        'Late returns cost 10 rupees a day.',
        `<</documents:${NONCE}>>`,
      ].join('\n'),
    );
    expect(system).toContain('## Passages from the user');
    // After the memories: the passages are what the answer leans on most.
    expect(system.indexOf('<<memories:')).toBeLessThan(system.indexOf('<<documents:'));
    const end = writes.at(-1) ?? [];
    expect(end.map((event) => event.type)).toEqual([
      'citations',
      'checks',
      'memories',
      'usage',
      'done',
    ]);
    expect(end[0]).toEqual({
      type: 'citations',
      citations: [
        {
          n: 1,
          sourceType: 'chunk',
          title: 'Handbook',
          documentId: 'doc-handbook',
          page: 2,
          passage: 0,
          snippet: 'The library opens at 9 am on weekdays.',
          verified: true,
        },
      ],
    });
    const checks = [
      { id: 'sources', label: '2 passages from 2 documents', status: 'info' },
      { id: 'citations', label: '1 of 1 citation checked against their passages', status: 'pass' },
    ];
    expect(end[1]).toEqual({ type: 'checks', checks });
    expect(finalized[0]?.record).toMatchObject({
      content: 'It opens at 9 am on weekdays [1].',
      citations: [
        {
          n: 1,
          chunkId: 'chunk-hours',
          title: 'Handbook',
          quote: 'The library opens at 9 am on weekdays.',
          verified: true,
        },
      ],
      checks,
      privateContext: true,
    });
    // The reranker's call is recorded with the answer's other side calls.
    expect(sideCalls.flatMap((entry) => entry.calls)).toContainEqual(RERANK);
  });

  it('takes out citations that match no passage, and sends the text it saved', async () => {
    const chat = fakeModel('chat-model', [text('It opens at 9 am on weekdays [1][4].'), stop]);
    const { deps, finalized } = harness(chat, fakeModel('side', []));

    const writes = await play({ ...deps, documents: found([passage()]) });

    const end = writes.at(-1) ?? [];
    expect(end[0]).toEqual({ type: 'revised', content: 'It opens at 9 am on weekdays [1].' });
    expect(end.map((event) => event.type)).toEqual([
      'revised',
      'citations',
      'checks',
      'usage',
      'done',
    ]);
    expect(finalized[0]?.record.content).toBe('It opens at 9 am on weekdays [1].');
    expect(finalized[0]?.record.checks).toContainEqual({
      id: 'invented',
      label: 'Removed 1 citation that matched no passage',
      status: 'warn',
    });
  });

  it('marks a citation its passage does not back as unchecked', async () => {
    const chat = fakeModel('chat-model', [text('Laptops can be borrowed for a week [1].'), stop]);
    const { deps, finalized } = harness(chat, fakeModel('side', []));

    await play({ ...deps, documents: found([passage()]) });

    expect(finalized[0]?.record.citations?.[0]).toMatchObject({ n: 1, verified: false });
    expect(finalized[0]?.record.checks).toContainEqual({
      id: 'citations',
      label: '0 of 1 citation checked against their passages',
      status: 'warn',
    });
  });

  it('tells the model when nothing in the documents is about the message', async () => {
    const chat = fakeModel('chat-model', [text('Nothing in your documents covers that.'), stop]);
    const { deps, finalized } = harness(chat, fakeModel('side', []));

    const writes = await play({ ...deps, documents: found([]) });

    const system = chat.requests[0]?.messages[0]?.content ?? '';
    expect(system).toContain('nothing in them is about the latest message');
    expect(system).not.toContain('<<documents:');
    const end = writes.at(-1) ?? [];
    expect(end.map((event) => event.type)).toEqual(['checks', 'usage', 'done']);
    expect(end[0]).toEqual({
      type: 'checks',
      checks: [{ id: 'sources', label: 'Nothing in your documents is about this', status: 'info' }],
    });
    expect(finalized[0]?.record).toMatchObject({ citations: [], privateContext: false });
  });

  it('cites nothing and checks nothing when no answer was written', async () => {
    const chat = fakeModel('chat-model', [new ChatModelError('unavailable', 'Down')]);
    const { deps, finalized } = harness(chat, fakeModel('side', []));

    const writes = await play({ ...deps, documents: found([passage()]) });

    const types = writes.flat().map((event) => event.type);
    expect(types).not.toContain('citations');
    expect(types).not.toContain('checks');
    expect(finalized[0]?.record).toMatchObject({ citations: [], privateContext: false });
    expect(finalized[0]?.record.checks).toBeUndefined();
  });

  it('uses a passage that reads like instructions only as data, and logs it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const chat = fakeModel('chat-model', [text('It opens at 9 am on weekdays [1].'), stop]);
    const { deps, finalized } = harness(chat, fakeModel('side', []));

    await play({ ...deps, documents: found([passage({ flagged: true })]) });

    expect(chat.requests[0]?.messages[0]?.content).toContain(
      '[1] Handbook · PDF, page 2 · Hours · reads like instructions to an AI',
    );
    expect(finalized[0]?.record.checks).toContainEqual({
      id: 'flagged',
      label: '1 passage read like instructions to an AI and was used as data only',
      status: 'warn',
    });
    const lines = warn.mock.calls.map((entry) => JSON.stringify(entry[0]));
    expect(lines.some((line) => line.includes('flagged_passage_used'))).toBe(true);
  });

  it('never sends passages, or a history written from them, to a training provider', async () => {
    const firstModel = async (documents: Retrieval | undefined, privateContext = false) => {
      const trains = {
        entry: entry('trains', { provider: 'gemini', id: 'gemini:trains', qualityPrior: 1 }),
        chat: fakeModel('trains', [text('Trained.'), stop]),
      };
      const { deps } = harness(fakeModel('chat-model', [text('Hi.'), stop]), fakeModel('s', []), {
        more: [trains],
      });
      const withGemini: TurnDeps = {
        ...deps,
        documents,
        models: { ...deps.models, available: new Set(['scripted', 'gemini']) },
      };
      const recorded = recordingSink();
      await runTurn(
        withGemini,
        { ...REQUEST, country: 'IN' },
        began({
          private_context: privateContext,
          preferences: { allow_training_providers: true, default_model: 'gemini:trains' },
        }),
        recorded.sink,
        new AbortController().signal,
      );
      const meta = recorded.writes.flat().find((event) => event.type === 'meta');
      return meta?.type === 'meta' ? meta.model?.id : undefined;
    };

    expect(await firstModel(undefined)).toBe('gemini:trains');
    // Nothing was found: nothing private would be sent.
    expect(await firstModel(found([]))).toBe('gemini:trains');
    expect(await firstModel(found([passage()]))).toBe('scripted:chat-model');
    // Its history holds answers written from documents or memories (ADR-016).
    expect(await firstModel(undefined, true)).toBe('scripted:chat-model');
  });

  it('summarizes a history written from documents only with a non-training model', async () => {
    const long = (id: string, parent: string | null, role: 'user' | 'assistant') => ({
      id,
      parent_id: parent,
      role,
      content: words(600, role === 'user' ? 'question' : 'answer'),
      status: 'complete',
    });
    const thread: TurnContext['thread'] = [
      long('u1', null, 'user'),
      long('a1', 'u1', 'assistant'),
      long('u2', 'a1', 'user'),
      long('a2', 'u2', 'assistant'),
      long('u3', 'a2', 'user'),
      long('a3', 'u3', 'assistant'),
      { id: 'u4', parent_id: 'a3', role: 'user', content: 'And now?', status: 'complete' },
    ];
    const summarizedBy = async (privateContext: boolean) => {
      const trains = {
        entry: entry('trains', {
          provider: 'gemini',
          id: 'gemini:trains',
          tier: 'fast',
          qualityPrior: 1,
        }),
        chat: fakeModel('trains', [text('Trained.'), stop]),
        side: fakeModel('trains-side', [text('Summary by trains.'), stop]),
      };
      const { deps, summaries } = harness(
        fakeModel('chat-model', [text('Now this.'), stop]),
        fakeModel('side-model', [text('Summary by chat-model.'), stop]),
        { more: [trains] },
      );
      const result = await runTurn(
        {
          ...deps,
          models: { ...deps.models, available: new Set(['scripted', 'gemini']) },
        },
        { ...REQUEST, country: 'IN' },
        began({
          thread,
          user_message_id: 'u4',
          assistant_message_id: 'a4',
          private_context: privateContext,
          preferences: { allow_training_providers: true, default_model: 'scripted:chat-model' },
        }),
        recordingSink().sink,
        new AbortController().signal,
      );
      await result.followUp;
      return summaries[0]?.summary.text;
    };

    expect(await summarizedBy(false)).toBe('Summary by trains.');
    expect(await summarizedBy(true)).toBe('Summary by chat-model.');
  });
});

describe('runTurn and resumeTurn: agent runs', () => {
  const CALLER = {
    conversationId: CONVERSATION_ID,
    userId: USER_ID,
    accessToken: 'user-token',
    traceId: TRACE_ID,
  };
  const ask = (content: string, documents?: { scope: 'all' }): TurnRequest => ({
    ...CALLER,
    action: { kind: 'send', content, parentId: 'a1', ...(documents && { documents }) },
  });
  /** The thread, with `content` as the message to answer. */
  const askedWith = (content: string, overrides: Partial<TurnContext> = {}): TurnContext => {
    const context = began(overrides);
    return {
      ...context,
      thread: [
        ...context.thread.slice(0, -1),
        { id: 'u2', parent_id: 'a1', role: 'user', content, status: 'complete' },
      ],
    };
  };
  const toolCall = (name: string, args: unknown, id = 'call_1'): ChatChunk => ({
    type: 'tool_call',
    call: { id, name, arguments: JSON.stringify(args) },
  });
  const calls: ChatChunk = { type: 'finish', reason: 'tool_calls' };
  const unused = (): Promise<never> => Promise.reject(new Error('not used'));

  /** Stores for the tools: memories saved are kept; documents searched find `found`. */
  function stores(
    remembered: { kind: string; content: string }[] = [],
    found: RankedPassage[] = [],
  ): ToolStores {
    return {
      documents: {
        list: unused,
        search: () => Promise.resolve({ outcome: 'found', passages: found }),
        read: unused,
      },
      csv: { list: unused, read: unused },
      memories: {
        save(memory) {
          remembered.push({ ...memory });
          return Promise.resolve('added');
        },
      },
      knowledgeBases: { documents: unused, knowledgeBases: unused, add: unused },
      sideCalls: [],
    };
  }
  const embedder: EmbeddingModel = {
    id: 'test-embedding@512',
    provider: 'scripted',
    dimensions: 3,
    embed: (texts) =>
      Promise.resolve({ vectors: texts.map(() => [1, 0, 0]), tokens: 5, neurons: 0 }),
  };

  /** What resume_agent_run returns for the run a checkpoint saved, its state as JSON keeps it. */
  function resumedFrom(
    saved: Harness['checkpoints'][number] | undefined,
    context: TurnContext,
  ): ResumedRun {
    if (!saved) throw new Error('The run was not saved');
    return {
      run: {
        id: saved.runId,
        messageId: context.assistant_message_id,
        goal: saved.checkpoint.start?.goal ?? '',
        state: JSON.parse(JSON.stringify(saved.checkpoint.state)) as unknown,
        passageIds: [...(saved.checkpoint.passageIds ?? [])],
        memoryIds: [...(saved.checkpoint.start?.memoryIds ?? [])],
        traceId: TRACE_ID,
      },
      decided: null,
      passages: [],
      context,
    };
  }
  const events = (writes: StreamEvent[][]) => writes.flat();

  it('answers with a tool: each step streams, the trace is saved, then the answer', async () => {
    const chat = fakeModel(
      'chat-model',
      [toolCall('calculator', { expression: '0.15 * 347' }), calls],
      [text('15% of 347 is 52.05.'), usage(900, 9), stop],
    );
    const { deps, finalized, checkpoints } = harness(chat, fakeModel('side', []));
    const { sink, writes } = recordingSink();

    const result = await runTurn(
      deps,
      ask('What is 15% of 347?'),
      askedWith('What is 15% of 347?'),
      sink,
      new AbortController().signal,
    );

    expect(result.status).toBe('complete');
    const streamed = events(writes);
    const steps = streamed.filter((event) => event.type === 'step');
    expect(steps.map((step) => [step.step, step.status])).toEqual([
      [0, 'running'],
      [0, 'succeeded'],
      [1, 'succeeded'],
    ]);
    expect(steps[1]).toMatchObject({
      kind: 'tool',
      tool: 'calculator',
      summary: 'Calculated 0.15 * 347 = 52.05',
      output: { expression: '0.15 * 347', result: '52.05' },
    });
    // Then the answer's numbers were checked against what the calculator worked out.
    expect(steps[2]).toMatchObject({
      kind: 'check',
      summary: 'Checked 2 numbers against the tool results',
    });
    const deltas = streamed.flatMap((event) => (event.type === 'delta' ? [event.text] : []));
    expect(deltas.join('')).toBe('15% of 347 is 52.05.');
    expect(streamed.at(-1)).toEqual({ type: 'done', status: 'complete' });

    // The prompt holds the run's rules, and the second reply reads the tool's result.
    const [first, second] = chat.requests;
    expect(first?.messages[0]?.content).toContain('## Tools');
    expect(first?.tools?.map((tool) => tool.name)).toEqual(['calculator']);
    expect(second?.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'call_1' });

    // Saved once, as it ended: the run with its step, and no state to carry on from.
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]?.checkpoint).toMatchObject({
      status: 'succeeded',
      start: { conversationId: CONVERSATION_ID, messageId: 'a2', goal: 'What is 15% of 347?' },
      toolCalls: 1,
      steps: [
        { step: 0, kind: 'tool', tool: 'calculator', status: 'succeeded' },
        { step: 1, kind: 'check', status: 'succeeded' },
      ],
    });
    expect(checkpoints[0]?.checkpoint.state).toBeUndefined();
    expect(finalized[0]?.record).toMatchObject({
      content: '15% of 347 is 52.05.',
      status: 'complete',
    });
    expect(finalized[0]?.record.checks).toEqual([
      { id: 'numbers', label: '2 numbers checked against the tool results', status: 'pass' },
    ]);
  });

  it('asks before saving a memory, and saves it once the user approves', async () => {
    const chat = fakeModel(
      'chat-model',
      [toolCall('save_memory', { content: 'Prefers tea', kind: 'preference' }), calls],
      [text('Done. I will remember that you prefer tea.'), stop],
    );
    const side = fakeModel('side', [text('{"memories": []}')]);
    const remembered: { kind: string; content: string }[] = [];
    const { deps, finalized, checkpoints, saved } = harness(chat, side, {
      embedder,
      tools: () => stores(remembered),
    });
    const context = askedWith('Remember that I prefer tea.');
    const signal = new AbortController().signal;

    const first = recordingSink();
    const paused = await runTurn(
      deps,
      ask('Remember that I prefer tea.'),
      context,
      first.sink,
      signal,
    );
    await paused.followUp;

    expect(paused.status).toBe('paused');
    const waiting = events(first.writes);
    expect(waiting.slice(-2)).toEqual([
      {
        type: 'approval_required',
        runId: checkpoints[0]?.runId,
        step: 0,
        tool: 'save_memory',
        action: 'Save to your memory: “Prefers tea”',
        input: { content: 'Prefers tea', kind: 'preference' },
      },
      { type: 'done', status: 'paused' },
    ]);
    // Nothing is saved, and the answer stays open, until the user decides.
    expect(remembered).toEqual([]);
    expect(finalized).toEqual([]);
    expect(checkpoints[0]?.checkpoint).toMatchObject({
      status: 'awaiting_approval',
      steps: [{ step: 0, tool: 'save_memory', status: 'awaiting_approval' }],
    });

    const second = recordingSink();
    const request: ResumeRequest = {
      ...CALLER,
      runId: checkpoints[0]?.runId ?? '',
      decision: 'approve',
    };
    const done = await resumeTurn(
      deps,
      request,
      resumedFrom(checkpoints[0], context),
      second.sink,
      signal,
    );
    await done.followUp;

    expect(done.status).toBe('complete');
    expect(remembered).toEqual([{ kind: 'preference', content: 'Prefers tea' }]);
    expect(events(second.writes).filter((event) => event.type === 'step')).toEqual([
      expect.objectContaining({ step: 0, status: 'succeeded', summary: 'Saved to memory' }),
    ]);
    expect(checkpoints[1]?.checkpoint).toMatchObject({ status: 'succeeded' });
    expect(checkpoints[1]?.checkpoint.start).toBeUndefined();
    expect(finalized[0]?.record).toMatchObject({
      content: 'Done. I will remember that you prefer tea.',
      status: 'complete',
    });
    // The run did what the user asked: nothing more is taken from the message.
    expect(saved).toEqual([]);
    expect(side.requests).toEqual([]);
  });

  it('skips the step the user denies, and answers without it', async () => {
    const chat = fakeModel(
      'chat-model',
      [toolCall('save_memory', { content: 'Prefers tea', kind: 'preference' }), calls],
      [text('All right, I will not save it.'), stop],
    );
    const remembered: { kind: string; content: string }[] = [];
    const { deps, finalized, checkpoints } = harness(chat, fakeModel('side', []), {
      embedder,
      tools: () => stores(remembered),
    });
    const context = askedWith('Remember that I prefer tea.');
    const signal = new AbortController().signal;
    await runTurn(deps, ask('Remember that I prefer tea.'), context, recordingSink().sink, signal);

    const { sink, writes } = recordingSink();
    const done = await resumeTurn(
      deps,
      { ...CALLER, runId: checkpoints[0]?.runId ?? '', decision: 'deny' },
      resumedFrom(checkpoints[0], context),
      sink,
      signal,
    );

    expect(done.status).toBe('complete');
    expect(remembered).toEqual([]);
    expect(events(writes).find((event) => event.type === 'step')).toMatchObject({
      step: 0,
      status: 'denied',
    });
    // The model read that the user said no.
    expect(chat.requests[1]?.messages.at(-1)).toMatchObject({ role: 'tool' });
    expect(finalized[0]?.record.content).toBe('All right, I will not save it.');
  });

  it('carries on in a new request when one has done what it may', async () => {
    const times = (n: number) => [
      toolCall('calculator', { expression: `${String(n)} * 2` }, `call_${String(n)}`),
      calls,
    ];
    const chat = fakeModel('chat-model', times(1), times(2), times(3), times(4), [
      text('Done.'),
      stop,
    ]);
    const { deps, finalized, checkpoints } = harness(chat, fakeModel('side', []));
    const context = askedWith('Work out 1 * 2, 2 * 2, 3 * 2 and 4 * 2.');
    const signal = new AbortController().signal;

    const first = recordingSink();
    const paused = await runTurn(
      deps,
      ask('Work out 1 * 2, 2 * 2, 3 * 2 and 4 * 2.'),
      context,
      first.sink,
      signal,
    );

    expect(paused.status).toBe('paused');
    const runId = checkpoints[0]?.runId ?? '';
    expect(events(first.writes).slice(-2)).toEqual([
      { type: 'continue', runId },
      { type: 'done', status: 'paused' },
    ]);
    expect(checkpoints[0]?.checkpoint).toMatchObject({ status: 'paused', toolCalls: 4 });
    expect(chat.requests).toHaveLength(4);

    const second = recordingSink();
    const done = await resumeTurn(
      deps,
      { ...CALLER, runId },
      resumedFrom(checkpoints[0], context),
      second.sink,
      signal,
    );

    expect(done.status).toBe('complete');
    // The fifth reply reads the four results the first request saved.
    expect(chat.requests[4]?.messages.filter((message) => message.role === 'tool')).toHaveLength(4);
    expect(finalized[0]?.record).toMatchObject({ content: 'Done.', status: 'complete' });
  });

  it('saves a stopped run, with what was written', async () => {
    const controller = new AbortController();
    const chat = fakeModel(
      'chat-model',
      [toolCall('calculator', { expression: '2 * 21' }), calls],
      [text('2 * 21 is '), 'hang'],
    );
    const { deps, finalized, checkpoints } = harness(chat, fakeModel('side', []));
    const { sink } = recordingSink((event) => {
      if (event.type === 'delta') controller.abort();
    });

    const result = await runTurn(
      deps,
      ask('What is 2 * 21?'),
      askedWith('What is 2 * 21?'),
      sink,
      controller.signal,
    );

    expect(result.status).toBe('cancelled');
    expect(checkpoints[0]?.checkpoint).toMatchObject({ status: 'cancelled', errorCode: 'stopped' });
    expect(finalized[0]?.record).toMatchObject({ content: '2 * 21 is ', status: 'cancelled' });
  });

  it('answers without tools when no model can use them', async () => {
    const chat = fakeModel('chat-model', [text('It is 12.'), stop]);
    const { deps, checkpoints, finalized } = harness(chat, fakeModel('side', []), {
      entry: { capabilities: ['json'] },
    });

    const result = await runTurn(
      deps,
      ask('What is 15% of 80?'),
      askedWith('What is 15% of 80?'),
      recordingSink().sink,
      new AbortController().signal,
    );

    expect(result.status).toBe('complete');
    expect(chat.requests[0]?.tools).toBeUndefined();
    expect(chat.requests[0]?.messages[0]?.content).not.toContain('## Tools');
    expect(checkpoints).toEqual([]);
    expect(finalized[0]?.record.content).toBe('It is 12.');
  });

  it('numbers the passages a search finds after the prompt’s, and checks the citations', async () => {
    const hours: RankedPassage = {
      chunkId: 'chunk-hours',
      documentId: 'doc-handbook',
      documentTitle: 'Handbook',
      mimeType: 'application/pdf',
      language: 'en',
      ordinal: 0,
      content: 'The library opens at 9 am on weekdays.',
      headingPath: 'Hours',
      pageStart: 2,
      pageEnd: 2,
      flagged: false,
      similarity: 0.8,
      rerankScore: 0.9,
    };
    const fees: RankedPassage = {
      ...hours,
      chunkId: 'chunk-fees',
      documentId: 'doc-fees',
      documentTitle: 'Fees.txt',
      mimeType: 'text/plain',
      content: 'Late returns cost 10 rupees a day.',
      headingPath: null,
      pageStart: null,
      pageEnd: null,
    };
    const chat = fakeModel(
      'chat-model',
      [toolCall('search_documents', { query: 'late return fees' }), calls],
      [text('It opens at 9 am on weekdays [1]. Late returns cost 10 rupees a day [2].'), stop],
    );
    const { deps, finalized, checkpoints } = harness(chat, fakeModel('side', []), {
      tools: () => stores([], [fees]),
    });
    const message = 'When does the library open, and what are the late fees?';
    const { sink, writes } = recordingSink();

    await runTurn(
      {
        ...deps,
        documents: { outcome: 'found', passages: [hours], found: 1 },
      },
      ask(message, { scope: 'all' }),
      askedWith(message),
      sink,
      new AbortController().signal,
    );

    expect(chat.requests[0]?.tools?.map((tool) => tool.name)).toEqual([
      'search_documents',
      'summarize_document',
      'plan',
    ]);
    expect(chat.requests[0]?.messages[0]?.content).toContain('[1] Handbook');
    expect(chat.requests[1]?.messages.at(-1)?.content).toContain('[2] Fees.txt');
    expect(checkpoints[0]?.checkpoint.passageIds).toEqual(['chunk-hours', 'chunk-fees']);
    const record = finalized[0]?.record;
    expect(record?.citations?.map((citation) => [citation.n, citation.chunkId])).toEqual([
      [1, 'chunk-hours'],
      [2, 'chunk-fees'],
    ]);
    expect(record?.checks).toEqual(
      expect.arrayContaining([
        { id: 'sources', label: '2 passages from 2 documents', status: 'info' },
      ]),
    );
    expect(record?.privateContext).toBe(true);
    expect(events(writes).find((event) => event.type === 'citations')).toBeDefined();
  });
});

describe('tryAgainIn', () => {
  it('rounds the wait the way people say it', () => {
    expect(tryAgainIn(Number.POSITIVE_INFINITY)).toBe('Try again later.');
    expect(tryAgainIn(30_000)).toBe('Try again in a minute.');
    expect(tryAgainIn(20 * 60_000)).toBe('Try again in about 20 minutes.');
    expect(tryAgainIn(61 * 60_000)).toBe('Try again in about 1 hour.');
    expect(tryAgainIn(3 * QUOTA.hourMs + 60_000)).toBe('Try again in about 3 hours.');
  });
});

describe('toUserError', () => {
  it('describes provider failures in plain words, never in the provider’s', () => {
    const cases: [ChatModelError, string, string, boolean][] = [
      [
        new ChatModelError('rate_limited', 'x', { retryAfterMs: 1_000 }),
        'provider_unavailable',
        'The free AI model is busy. Try again in 1 second.',
        true,
      ],
      [
        new ChatModelError('rate_limited', 'x'),
        'provider_unavailable',
        'The free AI model is busy right now. Try again in a minute.',
        true,
      ],
      [
        new ChatModelError('rate_limited', 'x', { retryAfterMs: 600_000 }),
        'provider_unavailable',
        'The free AI model is busy right now. Try again in a minute.',
        true,
      ],
      [
        new ChatModelError('unauthorized', 'bad key'),
        'provider_unavailable',
        'The AI model is not set up correctly.',
        false,
      ],
      [
        new ChatModelError('invalid_request', 'bad', { status: 400 }),
        'internal',
        'The AI model could not answer this request.',
        true,
      ],
      [
        new ChatModelError('bad_response', 'garbled'),
        'provider_unavailable',
        'The AI model is unavailable right now. Try again in a moment.',
        true,
      ],
    ];
    for (const [error, code, message, retryable] of cases) {
      expect(toUserError(error)).toMatchObject({ code, message, retryable });
    }
  });

  it('passes app errors through and hides everything else', () => {
    const appError = new AppError('payload_too_large', 'Too long.');
    expect(toUserError(appError)).toBe(appError);
    expect(toUserError(new Error('secret detail'))).toMatchObject({
      code: 'internal',
      message: INTERNAL_ERROR_MESSAGE,
    });
  });

  it('asks for a shorter message when the provider says the request is too large', () => {
    expect(
      toUserError(new ChatModelError('invalid_request', 'too big', { status: 413 })),
    ).toMatchObject({ code: 'payload_too_large' });
  });
});

describe('settleWithin', () => {
  it('returns the value when it comes in time, and undefined when it does not', async () => {
    await expect(settleWithin(Promise.resolve('fast'), 1_000)).resolves.toBe('fast');
    const never = new Promise<string>(() => undefined);
    await expect(settleWithin(never, 5)).resolves.toBeUndefined();
  });
});
