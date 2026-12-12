import { MESSAGE_TOO_LONG } from '@nexus/core';
import {
  createSseParser,
  ErrorEnvelopeSchema,
  MessageListSchema,
  parseStreamEvent,
  StopResponseSchema,
  type StreamEvent,
} from '@nexus/shared';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { TOO_FAST_MESSAGE } from '../src/routes/messages';
import { BUSY_MESSAGE } from '../src/turn/runner';
import { resetModelHealth } from './helpers/health';
import {
  createTestKeys,
  interceptFetch,
  json,
  PROJECT_URL,
  signToken,
  unexpected,
  USER_ID,
  type RecordedRequest,
  type TestKeys,
} from './helpers/auth';

let keys: TestKeys;
let token: string;
beforeAll(async () => {
  keys = await createTestKeys();
  token = await signToken(keys);
});

// Every test starts with healthy models: one test's staged rate limit must not route the next.
beforeEach(async () => {
  await resetModelHealth();
});

const BASE = 'https://nexus.example/api/v1/conversations';
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const USER_MESSAGE_ID = '22222222-2222-4222-8222-222222222201';
const ASSISTANT_ID = '22222222-2222-4222-8222-222222222202';
const OLD_ANSWER_ID = '22222222-2222-4222-8222-222222222203';

interface CallOptions {
  readonly method?: string;
  readonly body?: string;
  readonly token?: string;
  /** Bindings to replace, such as the limiter. */
  readonly bindings?: Partial<Cloudflare.Env>;
}

function call(path: string, init: CallOptions = {}): Promise<Response> {
  return Promise.resolve(
    createApp({ auth: { keySet: () => keys.keySet } }).request(
      `${BASE}${path}`,
      {
        method: init.method,
        body: init.body,
        headers: {
          authorization: `Bearer ${init.token ?? token}`,
          'content-type': 'application/json',
        },
      },
      init.bindings ? { ...env, ...init.bindings } : env,
    ),
  );
}

const send = (
  conversationId: string,
  content = 'Hello',
  extra: Pick<CallOptions, 'token' | 'bindings'> = {},
) =>
  call(`/${conversationId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content, parentId: null }),
    ...extra,
  });

/** A stand-in for the TURN_LIMITER binding: it allows, refuses or fails, and keeps the keys. */
function limiter(outcome: boolean | Error) {
  const keys: string[] = [];
  return {
    keys,
    limit({ key }: RateLimitOptions): Promise<RateLimitOutcome> {
      keys.push(key);
      return outcome instanceof Error
        ? Promise.reject(outcome)
        : Promise.resolve({ success: outcome });
    },
  };
}

// ── A fake Groq ─────────────────────────────────────────────────────────────────────────────
const sse = (payload: unknown): string =>
  `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
const delta = (content: string): string =>
  sse({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const finish = sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
const usage = (input: number, output: number): string =>
  sse({ choices: [], usage: { prompt_tokens: input, completion_tokens: output } });
const DONE = sse('[DONE]');

/** A streamed Groq answer. With `hang` it stays open until the call is aborted. */
function groqAnswer(parts: readonly string[], request: RecordedRequest, hang = false): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      if (!hang) {
        controller.close();
        return;
      }
      request.signal?.addEventListener(
        'abort',
        () => {
          controller.error(new DOMException('The operation was aborted.', 'AbortError'));
        },
        { once: true },
      );
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

/** A side task's request (a title): its system prompt names conversations. */
const isTitleRequest = (request: RecordedRequest): boolean =>
  request.body.includes('You name conversations.');

// ── A fake Supabase ─────────────────────────────────────────────────────────────────────────
function turnContext(overrides: Record<string, unknown> = {}) {
  return {
    user_message_id: USER_MESSAGE_ID,
    assistant_message_id: ASSISTANT_ID,
    title: 'Greetings',
    summary: null,
    summary_through_id: null,
    timezone: 'UTC',
    thread: [
      { id: USER_MESSAGE_ID, parent_id: null, role: 'user', content: 'Hello', status: 'complete' },
    ],
    preferences: { custom_instructions: '', response_style: 'balanced', preferred_language: 'en' },
    ...overrides,
  };
}

interface Backend {
  /** The answer of the chat model. */
  readonly answer?: (request: RecordedRequest) => Response;
  /** What begin_turn and begin_regenerate return. */
  readonly begin?: (request: RecordedRequest) => Response;
  readonly title?: string;
}

function backend(conversationId: string, options: Backend = {}) {
  return (request: RecordedRequest): Response => {
    if (request.url.origin === PROJECT_URL) {
      switch (request.url.pathname) {
        case '/rest/v1/rpc/begin_turn':
        case '/rest/v1/rpc/begin_regenerate':
          return (
            options.begin?.(request) ??
            json(turnContext({ title: options.title === undefined ? 'Hi' : '' }))
          );
        case '/rest/v1/rpc/finalize_turn':
        case '/rest/v1/rpc/save_summary':
        case '/rest/v1/rpc/record_usage':
          return new Response(null, { status: 204 });
        case '/rest/v1/conversations':
          return json([{ id: conversationId }]);
      }
    }
    if (request.url.href === GROQ_URL) {
      if (isTitleRequest(request)) {
        return groqAnswer([delta(options.title ?? 'A title'), finish, DONE], request);
      }
      return (
        options.answer?.(request) ??
        groqAnswer([delta('Hello'), delta(' there.'), finish, usage(100, 5), DONE], request)
      );
    }
    return unexpected(request);
  };
}

const rpc = (requests: readonly RecordedRequest[], name: string) =>
  requests.filter((request) => request.url.pathname === `/rest/v1/rpc/${name}`);
const bodyOf = (request: RecordedRequest | undefined): Record<string, unknown> =>
  JSON.parse(request?.body ?? 'null') as Record<string, unknown>;

/** Reads a turn's events as they arrive. */
function events(response: Response) {
  if (!response.body) throw new Error('The response has no body');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const queue: StreamEvent[] = [];
  const parser = createSseParser((message) => {
    queue.push(parseStreamEvent(message));
  });
  const next = async (): Promise<StreamEvent | undefined> => {
    while (queue.length === 0) {
      const { done, value } = await reader.read();
      if (done) return undefined;
      parser.push(value);
    }
    return queue.shift();
  };
  return {
    next,
    async until(type: StreamEvent['type']): Promise<StreamEvent[]> {
      const seen: StreamEvent[] = [];
      for (let event = await next(); event; event = await next()) {
        seen.push(event);
        if (event.type === type) break;
      }
      return seen;
    },
    async rest(): Promise<StreamEvent[]> {
      const seen: StreamEvent[] = [];
      for (let event = await next(); event; event = await next()) seen.push(event);
      return seen;
    },
    cancel: () => reader.cancel(),
  };
}

/** Each logged entry as one line of JSON. */
const logged = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((entry) => JSON.stringify(entry[0]));

const answerText = (list: readonly StreamEvent[]) =>
  list.map((event) => (event.type === 'delta' ? event.text : '')).join('');

describe('POST /api/v1/conversations/{id}/messages', () => {
  it('streams the answer from the conversation’s runner and saves it', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const response = await send(conversationId);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-trace-id')).toMatch(/^[0-9a-f]{32}$/);
    const list = await events(response).rest();
    expect(list.map((event) => event.type)).toEqual(
      expect.arrayContaining(['meta', 'delta', 'usage', 'done']),
    );
    expect(list[0]).toMatchObject({
      type: 'meta',
      conversationId,
      userMessageId: USER_MESSAGE_ID,
      assistantMessageId: ASSISTANT_ID,
      model: { id: 'groq:openai/gpt-oss-120b', provider: 'groq' },
    });
    expect(answerText(list)).toBe('Hello there.');
    expect(list.at(-1)).toEqual({ type: 'done', status: 'complete' });

    // The turn begins as the user, so Row Level Security applies…
    const [begin] = rpc(requests, 'begin_turn');
    expect(begin?.headers.get('authorization')).toBe(`Bearer ${token}`);
    // With nothing used yet today, the whole free allowance is left: the full daily cap.
    expect(bodyOf(begin)).toEqual({
      p_conversation_id: conversationId,
      p_parent_id: null,
      p_content: 'Hello',
      p_capacity_left: 1,
    });
    // …and the answer is saved with the secret key, for the verified user only.
    const [finalize] = rpc(requests, 'finalize_turn');
    expect(finalize?.headers.get('apikey')).toBe('sb_secret_test');
    expect(finalize?.headers.get('authorization')).toBeNull();
    expect(bodyOf(finalize)).toMatchObject({
      p_owner_id: USER_ID,
      p_assistant_id: ASSISTANT_ID,
      p_content: 'Hello there.',
      p_status: 'complete',
      p_usage: {
        provider: 'groq',
        model: 'groq:openai/gpt-oss-120b',
        input_tokens: 100,
        output_tokens: 5,
        outcome: 'ok',
      },
    });

    const groq = requests.filter((request) => request.url.href === GROQ_URL);
    expect(groq).toHaveLength(1);
    expect(groq[0]?.headers.get('authorization')).toBe('Bearer gsk_test_key');
    expect(bodyOf(groq[0])).toMatchObject({
      model: 'openai/gpt-oss-120b',
      stream: true,
      max_completion_tokens: 2_048,
      include_reasoning: false,
      reasoning_effort: 'low',
    });
  });

  it('names a new conversation while the answer is written', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId, { title: 'Friendly greeting' }));

    const list = await events(await send(conversationId)).rest();

    expect(list).toContainEqual({ type: 'title', title: 'Friendly greeting' });
    const update = requests.find((request) => request.method === 'PATCH');
    expect(update?.url.searchParams.get('id')).toBe(`eq.${conversationId}`);
    expect(update?.url.searchParams.get('title')).toBe('eq.');
    expect(update?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(bodyOf(update)).toEqual({ title: 'Friendly greeting' });
  });

  it('runs one answer at a time, and stops it on request', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(
      backend(conversationId, {
        answer: (request) => groqAnswer([delta('Hello')], request, true),
      }),
    );

    const first = events(await send(conversationId));
    expect((await first.until('delta')).at(-1)).toEqual({ type: 'delta', text: 'Hello' });

    const second = await send(conversationId, 'Are you there?');
    expect(second.status).toBe(409);
    const refused = ErrorEnvelopeSchema.parse(await second.json());
    expect(refused.error).toMatchObject({ code: 'conflict', message: BUSY_MESSAGE });
    expect(rpc(requests, 'begin_turn')).toHaveLength(1);

    const stop = await call(`/${conversationId}/stop`, { method: 'POST' });
    expect(StopResponseSchema.parse(await stop.json())).toEqual({ stopped: true });
    // The stop returns once the stopped answer is saved.
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_content: 'Hello',
      p_status: 'cancelled',
    });
    expect((await first.rest()).at(-1)).toEqual({ type: 'done', status: 'cancelled' });

    const again = await call(`/${conversationId}/stop`, { method: 'POST' });
    expect(StopResponseSchema.parse(await again.json())).toEqual({ stopped: false });
  });

  it('stops the answer when the browser stops reading', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(
      backend(conversationId, {
        answer: (request) => groqAnswer([delta('Hel')], request, true),
      }),
    );

    const stream = events(await send(conversationId));
    await stream.until('delta');
    await stream.cancel();

    await vi.waitFor(() => {
      expect(rpc(requests, 'finalize_turn')).toHaveLength(1);
    });
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_content: 'Hel',
      p_status: 'cancelled',
    });
  });

  it('keeps each user’s runner to themselves', async () => {
    const conversationId = crypto.randomUUID();
    const strangerToken = await signToken(keys, { sub: '99999999-9999-4999-8999-999999999999' });
    const requests = interceptFetch((request) => {
      // The stranger's begin_turn: Row Level Security hides the conversation.
      if (request.headers.get('authorization') === `Bearer ${strangerToken}`) {
        return json({ code: 'P0002', message: 'conversation_not_found' }, { status: 400 });
      }
      return backend(conversationId, {
        answer: (answer) => groqAnswer([delta('Mine')], answer, true),
      })(request);
    });

    const owner = events(await send(conversationId));
    await owner.until('delta');

    // Same conversation id, other user: not "busy", but "not found"; and nothing to stop.
    const stranger = await send(conversationId, 'Hi', { token: strangerToken });
    expect(stranger.status).toBe(404);
    const stop = await call(`/${conversationId}/stop`, { method: 'POST', token: strangerToken });
    expect(StopResponseSchema.parse(await stop.json())).toEqual({ stopped: false });

    await call(`/${conversationId}/stop`, { method: 'POST' });
    expect((await owner.rest()).at(-1)).toEqual({ type: 'done', status: 'cancelled' });
    expect(rpc(requests, 'finalize_turn')).toHaveLength(1);
  });

  it('refuses a message that is too long for the model before saving anything', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const response = await send(conversationId, 'word '.repeat(6_000));

    expect(response.status).toBe(413);
    const body = ErrorEnvelopeSchema.parse(await response.json());
    expect(body.error).toMatchObject({ code: 'payload_too_large', message: MESSAGE_TOO_LONG });
    expect(requests).toHaveLength(0);
  });

  it('says when today’s free messages are used up', async () => {
    const conversationId = crypto.randomUUID();
    interceptFetch(
      backend(conversationId, {
        begin: () => json({ code: 'P0001', message: 'daily_limit_reached' }, { status: 400 }),
      }),
    );

    const response = await send(conversationId);

    expect(response.status).toBe(429);
    const body = ErrorEnvelopeSchema.parse(await response.json());
    expect(body.error).toMatchObject({
      code: 'quota_exhausted',
      message: 'You have used today’s free messages. They reset at midnight UTC.',
      retryable: false,
    });
  });

  it('refuses answers started too quickly, before the runner or the database', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const tooFast = limiter(false);

    const response = await send(conversationId, 'Hello', { bindings: { TURN_LIMITER: tooFast } });

    expect(response.status).toBe(429);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error).toMatchObject({
      code: 'rate_limited',
      message: TOO_FAST_MESSAGE,
      retryable: true,
    });
    // Counted per user, by the id in their verified token.
    expect(tooFast.keys).toEqual([USER_ID]);
    expect(requests).toHaveLength(0);
    expect(logged(info).some((line) => line.includes('"turn_rate_limited"'))).toBe(true);
  });

  it('lets the answer through when the limiter cannot be asked', async () => {
    const conversationId = crypto.randomUUID();
    interceptFetch(backend(conversationId));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await send(conversationId, 'Hello', {
      bindings: { TURN_LIMITER: limiter(new Error('The limiter is down')) },
    });

    expect((await events(response).rest()).at(-1)).toEqual({ type: 'done', status: 'complete' });
    expect(logged(warn).some((line) => line.includes('"turn_rate_unchecked"'))).toBe(true);
  });

  it('reports a failed answer in the stream, after saving it', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(
      backend(conversationId, {
        answer: () =>
          json(
            { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } },
            { status: 429, headers: { 'retry-after': '12' } },
          ),
      }),
    );

    const list = await events(await send(conversationId)).rest();

    // gpt-oss-120b was rate limited, then gpt-oss-20b, Groq's other model, was too.
    expect(list[1]).toEqual({
      type: 'fallback',
      model: { id: 'groq:openai/gpt-oss-20b', provider: 'groq' },
      from: 'groq:openai/gpt-oss-120b',
      reason: 'rate_limited',
    });
    expect(list.at(-2)).toMatchObject({
      type: 'error',
      error: {
        code: 'provider_unavailable',
        message: 'The free AI model is busy. Try again in 12 seconds.',
      },
    });
    expect(list.at(-1)).toEqual({ type: 'done', status: 'error' });
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_status: 'error',
      p_usage: {
        model: 'groq:openai/gpt-oss-20b',
        outcome: 'rate_limited',
        fallback_from: 'groq:openai/gpt-oss-120b',
        fallback_notice: { from: 'groq:openai/gpt-oss-120b', reason: 'rate_limited' },
        attempts: [
          { provider: 'groq', model: 'groq:openai/gpt-oss-120b', outcome: 'rate_limited' },
        ],
        error_code: 'provider_unavailable',
        input_tokens: 0,
      },
    });
  });

  it('refuses an empty message, or unknown fields, before starting a turn', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const empty = await send(conversationId, '   ');
    expect(empty.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await empty.json()).error.message).toContain(
      'Write a message first.',
    );
    const extra = await call(`/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'Hi', parentId: null, userId: USER_ID }),
    });
    expect(extra.status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it('refuses a request body over 256 KiB without reading it into a turn', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const response = await send(conversationId, 'x'.repeat(300 * 1024));

    expect(response.status).toBe(413);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('payload_too_large');
    expect(requests).toHaveLength(0);
  });
});

describe('POST /api/v1/conversations/{id}/messages/{messageId}/regenerate', () => {
  it('writes a new answer to the same question', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const response = await call(`/${conversationId}/messages/${OLD_ANSWER_ID}/regenerate`, {
      method: 'POST',
    });

    expect((await events(response).rest()).at(-1)).toEqual({ type: 'done', status: 'complete' });
    expect(bodyOf(rpc(requests, 'begin_regenerate')[0])).toEqual({
      p_conversation_id: conversationId,
      p_assistant_id: OLD_ANSWER_ID,
      p_capacity_left: 1,
    });
    expect(rpc(requests, 'begin_turn')).toHaveLength(0);
  });

  it('counts against the same limit as a new message', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const tooFast = limiter(false);

    const response = await call(`/${conversationId}/messages/${OLD_ANSWER_ID}/regenerate`, {
      method: 'POST',
      bindings: { TURN_LIMITER: tooFast },
    });

    expect(response.status).toBe(429);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.code).toBe('rate_limited');
    expect(tooFast.keys).toEqual([USER_ID]);
    expect(requests).toHaveLength(0);
  });

  it('reports an answer that is not in the conversation as not found', async () => {
    const conversationId = crypto.randomUUID();
    interceptFetch(
      backend(conversationId, {
        begin: () => json({ code: 'P0002', message: 'message_not_found' }, { status: 400 }),
      }),
    );

    const response = await call(`/${conversationId}/messages/${OLD_ANSWER_ID}/regenerate`, {
      method: 'POST',
    });

    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(
      'That answer is not in this conversation.',
    );
  });
});

describe('GET /api/v1/conversations/{id}/messages', () => {
  const row = (
    id: string,
    parentId: string | null,
    role: string,
    minute: number,
    feedback: { rating: number; reason: string | null } | null = null,
    fallback: { from: string; reason: string } | null = null,
    citations: {
      ordinal: number;
      source_type: string;
      memory_items: { id: string; kind: string; content: string } | null;
    }[] = [],
  ) => ({
    id,
    parent_id: parentId,
    role,
    content: `${role} ${String(minute)}`,
    status: 'complete',
    error_code: null,
    model: role === 'assistant' ? 'groq:openai/gpt-oss-120b' : null,
    provider: role === 'assistant' ? 'groq' : null,
    input_tokens: null,
    output_tokens: null,
    latency_ms: null,
    created_at: `2026-12-11T10:0${String(minute)}:00.123456+00:00`,
    fallback_from: fallback?.from ?? null,
    fallback_reason: fallback?.reason ?? null,
    message_feedback: feedback,
    message_citations: citations,
  });
  const MEMORY_A = '00000000-0000-4000-8000-0000000000e1';
  const MEMORY_B = '00000000-0000-4000-8000-0000000000e2';

  it('returns the whole tree, oldest first, with the visible branch', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/conversations') {
        return json([{ active_leaf_id: ASSISTANT_ID }]);
      }
      if (request.url.pathname === '/rest/v1/messages') {
        // Newest first, as asked.
        return json([
          row(ASSISTANT_ID, USER_MESSAGE_ID, 'assistant', 2, { rating: 1, reason: null }, null, [
            {
              ordinal: 102,
              source_type: 'memory',
              memory_items: { id: MEMORY_B, kind: 'fact', content: 'Has a dog named Bruno' },
            },
            { ordinal: 1, source_type: 'chunk', memory_items: null },
            {
              ordinal: 101,
              source_type: 'memory',
              memory_items: { id: MEMORY_A, kind: 'preference', content: 'Prefers short answers' },
            },
            { ordinal: 103, source_type: 'memory', memory_items: null },
          ]),
          row(
            OLD_ANSWER_ID,
            USER_MESSAGE_ID,
            'assistant',
            1,
            { rating: -1, reason: 'incorrect' },
            { from: 'workers-ai:@cf/openai/gpt-oss-120b', reason: 'rate_limited' },
          ),
          row(USER_MESSAGE_ID, null, 'user', 0),
        ]);
      }
      return unexpected(request);
    });

    const response = await call(`/${conversationId}/messages`);

    expect(response.status).toBe(200);
    const list = MessageListSchema.parse(await response.json());
    expect(list.conversationId).toBe(conversationId);
    expect(list.activeLeafId).toBe(ASSISTANT_ID);
    expect(list.messages.map((message) => message.id)).toEqual([
      USER_MESSAGE_ID,
      OLD_ANSWER_ID,
      ASSISTANT_ID,
    ]);
    expect(list.messages[0]).toMatchObject({
      parentId: null,
      role: 'user',
      createdAt: '2026-12-11T10:00:00.123Z',
      feedback: null,
    });
    expect(list.messages[1]?.feedback).toEqual({ rating: 'down', reason: 'incorrect' });
    expect(list.messages[2]?.feedback).toEqual({ rating: 'up', reason: null });
    // An answer another model wrote keeps the notice its stream showed.
    expect(list.messages[1]?.fallback).toEqual({
      from: 'workers-ai:@cf/openai/gpt-oss-120b',
      reason: 'rate_limited',
    });
    expect(list.messages[2]?.fallback).toBeNull();
    // The memories an answer used, in the order it ranked them; a forgotten one is only counted.
    expect(list.messages[2]).toMatchObject({
      memories: [
        { id: MEMORY_A, kind: 'preference', content: 'Prefers short answers' },
        { id: MEMORY_B, kind: 'fact', content: 'Has a dog named Bruno' },
      ],
      forgottenMemories: 1,
    });
    expect(list.messages[1]).toMatchObject({ memories: [], forgottenMemories: 0 });

    const query = requests.find((request) => request.url.pathname === '/rest/v1/messages');
    expect(query?.url.searchParams.get('conversation_id')).toBe(`eq.${conversationId}`);
    expect(query?.url.searchParams.get('role')).toBe('in.(user,assistant)');
    expect(query?.url.searchParams.get('order')).toBe('created_at.desc,id.desc');
    expect(query?.url.searchParams.get('limit')).toBe('500');
    expect(query?.url.searchParams.get('select')).toContain('message_feedback(rating,reason)');
    expect(query?.url.searchParams.get('select')).toContain(
      'message_citations(ordinal,source_type,memory_items(id,kind,content))',
    );
    expect(query?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('reports a conversation the caller cannot see as not found', async () => {
    interceptFetch(() => json([]));

    const response = await call(`/${crypto.randomUUID()}/messages`);

    expect(response.status).toBe(404);
  });
});

describe('PATCH /api/v1/conversations/{id} (branches)', () => {
  it('switches the visible branch', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(() =>
      json([
        {
          id: conversationId,
          title: 'Chat',
          pinned: false,
          archived_at: null,
          project_id: null,
          model_preference: null,
          created_at: '2026-12-11T10:00:00+00:00',
          updated_at: '2026-12-11T10:00:00+00:00',
        },
      ]),
    );

    const response = await call(`/${conversationId}`, {
      method: 'PATCH',
      body: JSON.stringify({ activeLeafId: OLD_ANSWER_ID }),
    });

    expect(response.status).toBe(200);
    expect(bodyOf(requests[0])).toEqual({ active_leaf_id: OLD_ANSWER_ID });
  });

  it('reports a message from elsewhere as not in this conversation', async () => {
    interceptFetch(() =>
      json({ code: '23503', message: 'violates foreign key constraint' }, { status: 409 }),
    );

    const response = await call(`/${crypto.randomUUID()}`, {
      method: 'PATCH',
      body: JSON.stringify({ activeLeafId: OLD_ANSWER_ID }),
    });

    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(
      'That message is not in this conversation.',
    );
  });
});

describe('rating an answer', () => {
  const path = (conversationId: string) => `/${conversationId}/messages/${ASSISTANT_ID}/feedback`;
  const rate = (conversationId: string, body: unknown) =>
    call(path(conversationId), { method: 'PUT', body: JSON.stringify(body) });

  /** A database where the answer exists and `existing` says whether it was rated before. */
  function ratings(
    existing: boolean,
    insert: () => Response = () => new Response(null, { status: 201 }),
  ) {
    return interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/messages') return json([{ id: ASSISTANT_ID }]);
      if (request.url.pathname === '/rest/v1/message_feedback') {
        if (request.method === 'PATCH') return json(existing ? [{ id: 'f1' }] : []);
        if (request.method === 'POST') return insert();
        if (request.method === 'DELETE') return new Response(null, { status: 204 });
      }
      return unexpected(request);
    });
  }

  it('saves a first rating, with the reason for a down rating', async () => {
    const conversationId = crypto.randomUUID();
    const requests = ratings(false);

    const response = await rate(conversationId, { rating: 'down', reason: 'incorrect' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rating: 'down', reason: 'incorrect' });
    const check = requests[0];
    expect(check?.url.searchParams.get('id')).toBe(`eq.${ASSISTANT_ID}`);
    expect(check?.url.searchParams.get('conversation_id')).toBe(`eq.${conversationId}`);
    expect(check?.url.searchParams.get('role')).toBe('eq.assistant');
    const insert = requests.find((request) => request.method === 'POST');
    expect(bodyOf(insert)).toEqual({ message_id: ASSISTANT_ID, rating: -1, reason: 'incorrect' });
    // As the user, so Row Level Security sets and checks the owner.
    expect(insert?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  it('replaces an earlier rating', async () => {
    const requests = ratings(true);

    const response = await rate(crypto.randomUUID(), { rating: 'up' });

    expect(await response.json()).toEqual({ rating: 'up', reason: null });
    const update = requests.find((request) => request.method === 'PATCH');
    expect(update?.url.searchParams.get('message_id')).toBe(`eq.${ASSISTANT_ID}`);
    expect(bodyOf(update)).toEqual({ rating: 1, reason: null });
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('updates the rating another request saved first', async () => {
    let updates = 0;
    const requests = interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/messages') return json([{ id: ASSISTANT_ID }]);
      if (request.method === 'PATCH') {
        updates += 1;
        return json(updates === 1 ? [] : [{ id: 'f1' }]);
      }
      if (request.method === 'POST') {
        return json({ code: '23505', message: 'duplicate key value' }, { status: 409 });
      }
      return unexpected(request);
    });

    const response = await rate(crypto.randomUUID(), { rating: 'up' });

    expect(response.status).toBe(200);
    expect(requests.filter((request) => request.method === 'PATCH')).toHaveLength(2);
  });

  it('refuses a reason for an up rating, and unknown reasons', async () => {
    const requests = ratings(false);

    expect((await rate(crypto.randomUUID(), { rating: 'up', reason: 'other' })).status).toBe(400);
    expect((await rate(crypto.randomUUID(), { rating: 'down', reason: 'rude' })).status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it('reports a message that is not an answer in this conversation as not found', async () => {
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/messages' ? json([]) : unexpected(request),
    );

    const response = await rate(crypto.randomUUID(), { rating: 'up' });

    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(
      'That answer is not in this conversation.',
    );
    expect(requests).toHaveLength(1);
  });

  it('removes a rating', async () => {
    const requests = ratings(true);

    const response = await call(path(crypto.randomUUID()), { method: 'DELETE' });

    expect(response.status).toBe(204);
    const removal = requests.find((request) => request.method === 'DELETE');
    expect(removal?.url.searchParams.get('message_id')).toBe(`eq.${ASSISTANT_ID}`);
  });
});
