import {
  AppError,
  ChatModelError,
  estimateTokens,
  INTERNAL_ERROR_MESSAGE,
  type ChatChunk,
  type ChatModel,
  type ChatRequest,
} from '@nexus/core';
import type { StreamEvent } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import type { SummaryRecord, TurnRecord } from '../src/db/system-repo';
import type { TurnContext } from '../src/db/turn-repo';
import type { EventSink } from '../src/turn/events';
import {
  runTurn,
  settleWithin,
  toUserError,
  type TurnDeps,
  type TurnRequest,
} from '../src/turn/turn';
import { USER_ID } from './helpers/auth';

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
    ...overrides,
  };
}

interface Harness {
  readonly deps: TurnDeps;
  readonly finalized: { ownerId: string; assistantId: string; record: TurnRecord }[];
  readonly summaries: { ownerId: string; conversationId: string; summary: SummaryRecord }[];
  readonly titles: { conversationId: string; title: string }[];
}

function harness(
  chat: ChatModel,
  side: ChatModel,
  finalize: () => Promise<'saved' | 'already_closed'> = () => Promise.resolve('saved'),
): Harness {
  const finalized: Harness['finalized'] = [];
  const summaries: Harness['summaries'] = [];
  const titles: Harness['titles'] = [];
  let clock = 1_000;
  return {
    finalized,
    summaries,
    titles,
    deps: {
      models: { chat, side },
      turns: {
        beginTurn: () => Promise.reject(new Error('not used')),
        beginRegenerate: () => Promise.reject(new Error('not used')),
        setTitleIfEmpty(conversationId, title) {
          titles.push({ conversationId, title });
          return Promise.resolve(true);
        },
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
      },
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
      model: { id: 'fake:chat-model', provider: 'fake' },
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
          provider: 'fake',
          model: 'fake:chat-model',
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

    expect(result).toEqual({ status: 'error', followUp: undefined });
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

    expect(result).toEqual({ status: 'cancelled', followUp: undefined });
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
        finalize,
      );
      const { sink, writes } = recordingSink();

      const result = await runTurn(deps, REQUEST, began(), sink, new AbortController().signal);

      expect(result).toEqual({ status: 'error', followUp: undefined });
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
