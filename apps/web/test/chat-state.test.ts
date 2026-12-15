import { messageTree } from '@nexus/core';
import type { ErrorBody, MessageList, StreamEvent } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  awaitedStep,
  chatReducer,
  EMPTY_CHAT,
  firstTurnState,
  runWaits,
  shownThread,
  type ChatAction,
  type ChatMessage,
  type ChatState,
} from '@/lib/chat/state';

const T0 = '2026-12-11T10:00:00.000Z';
const T1 = '2026-12-11T10:01:00.000Z';
const T2 = '2026-12-11T10:02:00.000Z';

function message(
  fields: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'parentId'>,
): ChatMessage {
  return {
    content: '',
    status: 'complete',
    errorCode: null,
    model: null,
    provider: null,
    inputTokens: null,
    outputTokens: null,
    latencyMs: null,
    createdAt: T0,
    feedback: null,
    fallback: null,
    memories: [],
    forgottenMemories: 0,
    images: [],
    citations: [],
    checks: [],
    run: null,
    ...fields,
  };
}

const meta = (userMessageId: string, assistantMessageId: string): StreamEvent => ({
  type: 'meta',
  conversationId: 'c1',
  userMessageId,
  assistantMessageId,
  model: { id: 'groq:openai/gpt-oss-120b', provider: 'groq' },
  traceId: 't1',
});

const event = (streamEvent: StreamEvent, now = T1): ChatAction => ({
  type: 'turn_event',
  event: streamEvent,
  now,
});

const run = (state: ChatState, ...actions: ChatAction[]): ChatState =>
  actions.reduce(chatReducer, state);

const find = (state: ChatState, id: string) => state.messages.find((m) => m.id === id);

const list = (messages: ChatMessage[], activeLeafId: string | null): MessageList => ({
  conversationId: '00000000-0000-4000-8000-000000000001',
  activeLeafId,
  messages,
});

/** A first question and its finished answer. */
const question = message({ id: 'u1', role: 'user', parentId: null, content: 'Hi' });
const answer = message({ id: 'a1', role: 'assistant', parentId: 'u1', content: 'Hello' });
const answered: ChatState = { messages: [question, answer], activeLeafId: 'a1', turn: null };

describe('chatReducer: a turn', () => {
  it('shows the question and fills in the answer as the stream arrives', () => {
    let state = chatReducer(EMPTY_CHAT, {
      type: 'turn_requested',
      question: { content: 'Hi', parentId: null },
      afterId: null,
    });
    expect(state.turn).toEqual({
      assistantId: null,
      stopping: false,
      question: { content: 'Hi', parentId: null },
      afterId: null,
    });

    state = chatReducer(state, event(meta('u1', 'a1')));
    expect(state.messages).toEqual([
      message({ id: 'u1', role: 'user', parentId: null, content: 'Hi', createdAt: T1 }),
      message({
        id: 'a1',
        role: 'assistant',
        parentId: 'u1',
        status: 'streaming',
        model: 'groq:openai/gpt-oss-120b',
        provider: 'groq',
        createdAt: T1,
        // The request's, for a report about the answer.
        traceId: 't1',
      }),
    ]);
    expect(state.activeLeafId).toBe('a1');
    expect(state.turn?.assistantId).toBe('a1');

    state = run(
      state,
      event({ type: 'delta', text: 'Hel' }),
      event({ type: 'delta', text: 'lo' }),
      event({
        type: 'usage',
        inputTokens: 12,
        outputTokens: 3,
        firstTokenMs: 300,
        totalMs: 1234.6,
      }),
      event({ type: 'done', status: 'complete' }),
      { type: 'turn_ended', end: 'done' },
    );
    expect(find(state, 'a1')).toMatchObject({
      content: 'Hello',
      status: 'complete',
      inputTokens: 12,
      outputTokens: 3,
      latencyMs: 1235,
    });
    expect(find(state, 'a1')?.interrupted).toBeUndefined();
    expect(state.turn).toBeNull();
  });

  it('adds a regenerated answer beside the old one, under the same question', () => {
    const state = run(
      answered,
      { type: 'turn_requested', question: null, afterId: 'u1' },
      event(meta('u1', 'a2'), T2),
    );

    expect(state.messages.map((m) => [m.id, m.parentId])).toEqual([
      ['u1', null],
      ['a1', 'u1'],
      ['a2', 'u1'],
    ]);
    expect(state.activeLeafId).toBe('a2');
  });

  it('names the model that took over before the first word, and the one it replaced', () => {
    const state = run(
      firstTurnState('Hi'),
      event(meta('u1', 'a1')),
      event({
        type: 'fallback',
        model: { id: 'workers-ai:@cf/openai/gpt-oss-120b', provider: 'workers-ai' },
        from: 'groq:openai/gpt-oss-120b',
        reason: 'rate_limited',
      }),
      event({
        type: 'fallback',
        model: { id: 'workers-ai:@cf/google/gemma-4-26b-a4b-it', provider: 'workers-ai' },
        from: 'workers-ai:@cf/openai/gpt-oss-120b',
        reason: 'unavailable',
      }),
      event({ type: 'delta', text: 'Hello' }),
    );
    expect(find(state, 'a1')).toMatchObject({
      model: 'workers-ai:@cf/google/gemma-4-26b-a4b-it',
      provider: 'workers-ai',
      content: 'Hello',
      fallback: { from: 'groq:openai/gpt-oss-120b', reason: 'rate_limited' },
    });
  });

  it('lists the memories the answer used when its stream says so', () => {
    const used = [
      { id: '00000000-0000-4000-8000-0000000000e1', kind: 'fact', content: 'Has a dog' },
    ] as const;
    const state = run(
      firstTurnState('Hi'),
      event(meta('u1', 'a1')),
      event({ type: 'delta', text: 'Hello' }),
      event({ type: 'memories', memories: [...used] }),
    );
    expect(find(state, 'a1')).toMatchObject({ memories: used, forgottenMemories: 0 });
    expect(find(state, 'u1')?.memories).toEqual([]);
  });

  it('takes the saved text, the citations and the checks of an answer from documents', () => {
    const citation = {
      n: 1,
      sourceType: 'chunk',
      title: 'Handbook',
      documentId: '00000000-0000-4000-8000-0000000000d1',
      page: 2,
      snippet: 'The library opens at 9 am.',
      verified: true,
    } as const;
    const check = { id: 'citations', label: '1 of 1 citation checked', status: 'pass' } as const;
    const state = run(
      firstTurnState('When does it open?'),
      event(meta('u1', 'a1')),
      event({ type: 'delta', text: 'At 9 am [1][4].' }),
      event({ type: 'revised', content: 'At 9 am [1].' }),
      event({ type: 'citations', citations: [citation] }),
      event({ type: 'checks', checks: [check] }),
      event({ type: 'done', status: 'complete' }),
    );
    expect(find(state, 'a1')).toMatchObject({
      content: 'At 9 am [1].',
      citations: [citation],
      checks: [check],
    });
    expect(find(state, 'u1')).toMatchObject({ citations: [], checks: [] });
  });

  it('shows an answer no model could take without a model', () => {
    const noModel: StreamEvent = {
      type: 'meta',
      conversationId: 'c1',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      traceId: 't1',
    };
    const state = run(firstTurnState('Hi'), event(noModel));
    expect(find(state, 'a1')).toMatchObject({ model: null, provider: null, status: 'streaming' });
  });

  it('keeps the error an answer failed with', () => {
    const error: ErrorBody = {
      code: 'rate_limited',
      message: 'The free AI model is busy. Try again in 12 seconds.',
      traceId: 't1',
      retryable: true,
    };
    const state = run(
      firstTurnState('Hi'),
      event(meta('u1', 'a1')),
      event({ type: 'error', error }),
      event({ type: 'done', status: 'error' }),
      { type: 'turn_ended', end: 'done' },
    );

    expect(find(state, 'a1')).toMatchObject({ status: 'error', errorCode: 'rate_limited', error });
  });

  it('marks an answer whose stream was cut as interrupted, and a stopped one as not', () => {
    const streaming = run(
      firstTurnState('Hi'),
      event(meta('u1', 'a1')),
      event({ type: 'delta', text: 'Part' }),
    );

    const cut = chatReducer(streaming, { type: 'turn_ended', end: 'cut' });
    expect(find(cut, 'a1')).toMatchObject({
      status: 'cancelled',
      interrupted: true,
      content: 'Part',
      traceId: 't1',
    });
    expect(cut.turn).toBeNull();

    const stopped = chatReducer(streaming, { type: 'turn_ended', end: 'stopped' });
    expect(find(stopped, 'a1')).toMatchObject({ status: 'cancelled', interrupted: false });
  });

  it('leaves a finished answer as it is when the turn ends', () => {
    const finished = run(
      firstTurnState('Hi'),
      event(meta('u1', 'a1')),
      event({ type: 'done', status: 'complete' }),
    );
    const ended = chatReducer(finished, { type: 'turn_ended', end: 'cut' });
    expect(find(ended, 'a1')).toEqual(find(finished, 'a1'));
  });

  it('ignores stream events when no answer is being written', () => {
    expect(chatReducer(answered, event({ type: 'delta', text: 'x' }))).toBe(answered);
  });

  it('forgets a turn the server refused', () => {
    const state = run(answered, { type: 'turn_requested', question: null, afterId: 'u1' });
    expect(chatReducer(state, { type: 'turn_refused' })).toEqual(answered);
  });

  it('notes that the user asked to stop, only while a turn runs', () => {
    const running = run(firstTurnState('Hi'), { type: 'stopping' });
    expect(running.turn?.stopping).toBe(true);
    expect(chatReducer(answered, { type: 'stopping' })).toBe(answered);
  });
});

describe('chatReducer: loading and changes', () => {
  it('takes the server copy, except an answer the server has not closed yet', () => {
    const local: ChatState = {
      ...answered,
      messages: [
        question,
        { ...answer, status: 'cancelled', content: 'Part', interrupted: true },
        message({ id: 'x1', role: 'user', parentId: 'a1', content: 'Only here' }),
      ],
    };
    const fromServer = [
      { ...question, content: 'Hi (server)' },
      { ...answer, status: 'streaming' as const },
    ];

    const state = chatReducer(local, { type: 'loaded', list: list(fromServer, 'a1') });

    expect(state.messages.map((m) => [m.id, m.content, m.status])).toEqual([
      ['u1', 'Hi (server)', 'complete'],
      ['a1', 'Part', 'cancelled'],
      ['x1', 'Only here', 'complete'],
    ]);
  });

  it('keeps what only the screen knows about a message the server has closed', () => {
    const fallback = { from: 'groq:openai/gpt-oss-120b', reason: 'timeout' } as const;
    const local: ChatState = {
      ...answered,
      messages: [
        question,
        { ...answer, status: 'cancelled', interrupted: true, fallback, traceId: 't9' },
      ],
    };
    const state = chatReducer(local, {
      type: 'loaded',
      list: list([question, { ...answer, status: 'cancelled', content: 'Saved' }], 'a1'),
    });
    expect(find(state, 'a1')).toMatchObject({
      content: 'Saved',
      interrupted: true,
      fallback,
      traceId: 't9',
    });
  });

  it('shows the notice the server saved with the answer', () => {
    const streamed = { from: 'groq:openai/gpt-oss-120b', reason: 'timeout' } as const;
    const saved = { from: 'gemini:gemini-4-hydrogen', reason: 'no_consent' } as const;
    const local: ChatState = {
      ...answered,
      messages: [question, { ...answer, fallback: streamed }],
    };
    const state = chatReducer(local, {
      type: 'loaded',
      list: list([question, { ...answer, fallback: saved }], 'a1'),
    });
    expect(find(state, 'a1')?.fallback).toEqual(saved);
  });

  it("follows the server's branch, unless an answer is being written", () => {
    const second = message({ id: 'a2', role: 'assistant', parentId: 'u1', createdAt: T1 });
    const loaded = list([question, answer, second], 'a2');

    expect(chatReducer(answered, { type: 'loaded', list: loaded }).activeLeafId).toBe('a2');

    const running = run(answered, { type: 'turn_requested', question: null, afterId: 'u1' });
    expect(chatReducer(running, { type: 'loaded', list: loaded }).activeLeafId).toBe('a1');
  });

  it('switches branch and records ratings', () => {
    const rated = run(
      answered,
      { type: 'branch', leafId: 'u1' },
      { type: 'feedback', messageId: 'a1', feedback: { rating: 'down', reason: 'incorrect' } },
    );
    expect(rated.activeLeafId).toBe('u1');
    expect(find(rated, 'a1')?.feedback).toEqual({ rating: 'down', reason: 'incorrect' });
    expect(find(rated, 'u1')?.feedback).toBeNull();

    const cleared = chatReducer(rated, { type: 'feedback', messageId: 'a1', feedback: null });
    expect(find(cleared, 'a1')?.feedback).toBeNull();
  });

  it('starts over on reset', () => {
    expect(chatReducer(answered, { type: 'reset' })).toBe(EMPTY_CHAT);
  });
});

describe('shownThread', () => {
  const second = message({ id: 'a2', role: 'assistant', parentId: 'u1', createdAt: T1 });
  const tree = messageTree([question, answer, second]);

  it('shows the visible branch', () => {
    const ids = (state: ChatState) => shownThread(tree, state).map((m) => m.id);
    expect(ids({ ...answered, activeLeafId: 'a1' })).toEqual(['u1', 'a1']);
    expect(ids({ ...answered, activeLeafId: 'a2' })).toEqual(['u1', 'a2']);
  });

  it('while a turn starts, shows only what it continues from', () => {
    const regenerating = run(answered, { type: 'turn_requested', question: null, afterId: 'u1' });
    expect(shownThread(tree, regenerating).map((m) => m.id)).toEqual(['u1']);
    expect(shownThread(tree, firstTurnState('Hi'))).toEqual([]);
  });

  it('a new conversation starts with its first question pending', () => {
    expect(firstTurnState('Hi')).toEqual({
      messages: [],
      activeLeafId: null,
      turn: {
        assistantId: null,
        stopping: false,
        question: { content: 'Hi', parentId: null, images: [] },
        afterId: null,
      },
    });
    const image = {
      id: '00000000-0000-4000-8000-0000000000a1',
      mimeType: 'image/png' as const,
      width: 300,
      height: 7,
    };
    expect(firstTurnState('What is this?', [image]).turn?.question?.images).toEqual([image]);
  });
});

describe('chatReducer: tasks', () => {
  const RUN = '00000000-0000-4000-8000-0000000000f1';
  const asking = { content: 'Remember I like tea', parentId: null };
  const started = (): ChatState =>
    run(
      EMPTY_CHAT,
      { type: 'turn_requested', question: asking, afterId: null },
      event(meta('u1', 'a1')),
    );
  const step = (
    fields: Partial<Extract<StreamEvent, { type: 'step' }>> & { step: number },
  ): StreamEvent => ({ type: 'step', runId: RUN, kind: 'tool', status: 'running', ...fields });
  const calculated = step({
    step: 0,
    tool: 'calculator',
    status: 'succeeded',
    summary: 'Calculated 2 + 2 = 4',
    input: { expression: '2 + 2' },
    output: { value: '4' },
  });
  const approval: StreamEvent = {
    type: 'approval_required',
    runId: RUN,
    step: 1,
    tool: 'save_memory',
    action: 'Save to your memory: “Likes tea”',
    input: { content: 'Likes tea' },
  };
  /** The first request of a task that waits for the user's approval, ended. */
  const waiting = (): ChatState =>
    run(
      started(),
      event(step({ step: 0, tool: 'calculator', input: { expression: '2 + 2' } })),
      event(calculated),
      event(
        step({
          step: 1,
          tool: 'save_memory',
          status: 'awaiting_approval',
          action: 'Save to your memory: “Likes tea”',
          input: { content: 'Likes tea' },
        }),
      ),
      event(approval),
      event({ type: 'done', status: 'paused' }),
      { type: 'turn_ended', end: 'done' },
    );

  it('follows the steps of the task that writes an answer, each as its last event says', () => {
    let state = run(
      started(),
      event(step({ step: 0, tool: 'calculator', input: { expression: '2 + 2' } })),
    );
    expect(find(state, 'a1')?.run).toEqual({
      id: RUN,
      status: 'running',
      steps: [
        {
          step: 0,
          kind: 'tool',
          tool: 'calculator',
          status: 'running',
          input: { expression: '2 + 2' },
        },
      ],
    });

    state = run(
      state,
      event(step({ step: 1, kind: 'check', status: 'succeeded' })),
      event(calculated),
      event({ type: 'delta', text: '2 + 2 is 4.' }),
      event({ type: 'done', status: 'complete' }),
      { type: 'turn_ended', end: 'done' },
    );
    expect(find(state, 'a1')).toMatchObject({
      content: '2 + 2 is 4.',
      status: 'complete',
      run: {
        id: RUN,
        status: 'succeeded',
        steps: [
          {
            step: 0,
            kind: 'tool',
            tool: 'calculator',
            status: 'succeeded',
            summary: 'Calculated 2 + 2 = 4',
            input: { expression: '2 + 2' },
            output: { value: '4' },
          },
          { step: 1, kind: 'check', status: 'succeeded' },
        ],
      },
    });
  });

  it('keeps an answer open while its task waits for approval, and shows what waits', () => {
    const state = waiting();
    const answer = find(state, 'a1');
    expect(answer?.status).toBe('streaming');
    expect(answer?.interrupted).toBeUndefined();
    expect(answer?.run?.status).toBe('awaiting_approval');
    expect(awaitedStep(answer?.run ?? null)).toEqual({
      step: 1,
      kind: 'tool',
      tool: 'save_memory',
      status: 'awaiting_approval',
      action: 'Save to your memory: “Likes tea”',
      input: { content: 'Likes tea' },
    });
    expect(runWaits(answer?.run ?? null)).toBe(true);
    expect(state.turn).toBeNull();
  });

  it('carries the same answer on once the user decides', () => {
    let state = chatReducer(waiting(), {
      type: 'turn_resumed',
      assistantId: 'a1',
      decision: 'approve',
    });
    expect(state.turn).toEqual({
      assistantId: 'a1',
      stopping: false,
      question: null,
      afterId: 'u1',
      resumed: true,
      decision: 'approve',
    });

    state = run(
      state,
      // The request is answered by another model this time.
      event({
        type: 'meta',
        conversationId: 'c1',
        userMessageId: 'u1',
        assistantMessageId: 'a1',
        model: { id: 'workers-ai:@cf/google/gemma-4-26b-a4b-it', provider: 'workers-ai' },
        traceId: 't2',
      }),
      event(step({ step: 1, tool: 'save_memory', action: 'Save to your memory: “Likes tea”' })),
    );
    expect(find(state, 'a1')?.run?.status).toBe('running');
    // A report about it names the request that carries it on.
    expect(find(state, 'a1')?.traceId).toBe('t2');
    expect(awaitedStep(find(state, 'a1')?.run ?? null)).toBeUndefined();

    state = run(
      state,
      event(
        step({ step: 1, tool: 'save_memory', status: 'succeeded', summary: 'Saved to memory' }),
      ),
      event({ type: 'delta', text: 'Saved.' }),
      event({ type: 'done', status: 'complete' }),
      { type: 'turn_ended', end: 'done' },
    );
    expect(state.messages.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(find(state, 'a1')).toMatchObject({
      content: 'Saved.',
      status: 'complete',
      model: 'workers-ai:@cf/google/gemma-4-26b-a4b-it',
      provider: 'workers-ai',
      run: { status: 'succeeded' },
    });
    expect(find(state, 'a1')?.run?.steps.map((s) => s.status)).toEqual(['succeeded', 'succeeded']);
  });

  it('marks a task paused between its requests', () => {
    const state = run(
      started(),
      event(calculated),
      event({ type: 'continue', runId: RUN }),
      event({ type: 'done', status: 'paused' }),
    );
    expect(find(state, 'a1')).toMatchObject({ status: 'streaming', run: { status: 'paused' } });
  });

  it('cancels the steps left unfinished when the answer is stopped or cut off', () => {
    const stopped = run(
      started(),
      event(calculated),
      event(step({ step: 1, tool: 'calculator' })),
      event({ type: 'done', status: 'cancelled' }),
      { type: 'turn_ended', end: 'done' },
    );
    expect(find(stopped, 'a1')?.run).toMatchObject({ status: 'cancelled' });
    expect(find(stopped, 'a1')?.run?.steps.map((s) => s.status)).toEqual([
      'succeeded',
      'cancelled',
    ]);

    const cut = run(started(), event(step({ step: 0, tool: 'calculator' })), {
      type: 'turn_ended',
      end: 'cut',
    });
    expect(find(cut, 'a1')).toMatchObject({ status: 'cancelled', interrupted: true });
    expect(find(cut, 'a1')?.run).toMatchObject({ status: 'cancelled' });
  });

  it('closes an answer that waits when a new turn starts, as the server does', () => {
    const state = run(
      waiting(),
      {
        type: 'turn_requested',
        question: { content: 'Never mind', parentId: 'a1' },
        afterId: 'a1',
      },
      event(meta('u2', 'a2'), T2),
    );
    expect(find(state, 'a1')).toMatchObject({ status: 'cancelled', run: { status: 'cancelled' } });
    expect(find(state, 'a1')?.run?.steps.map((s) => s.status)).toEqual(['succeeded', 'cancelled']);
    expect(find(state, 'a2')?.status).toBe('streaming');
  });

  it("takes the server's copy of an answer whose task waits, over one this screen closed", () => {
    const closedHere = run(
      waiting(),
      { type: 'turn_resumed', assistantId: 'a1' },
      {
        type: 'turn_ended',
        end: 'cut',
      },
    );
    expect(find(closedHere, 'a1')?.status).toBe('cancelled');

    const saved = message({
      id: 'a1',
      role: 'assistant',
      parentId: 'u1',
      status: 'streaming',
      run: {
        id: RUN,
        status: 'paused',
        steps: [{ step: 0, kind: 'tool', tool: 'calculator', status: 'succeeded' }],
      },
    });
    const state = chatReducer(closedHere, {
      type: 'loaded',
      list: list([message({ id: 'u1', role: 'user', parentId: null }), saved], 'a1'),
    });
    expect(find(state, 'a1')).toMatchObject({ status: 'streaming', run: { status: 'paused' } });
  });
});
