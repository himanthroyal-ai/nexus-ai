import { BREAKER, MESSAGE_TOO_LONG } from '@nexus/core';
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
import { RUN_NOT_FOUND } from '../src/db/system-repo';
import { IMAGES_NOT_FOUND } from '../src/db/turn-repo';
import { TOO_FAST_MESSAGE } from '../src/routes/messages';
import { BUSY_MESSAGE } from '../src/turn/runner';
import { NO_VISION_MODEL } from '../src/turn/turn';
import { coordinator, resetModelHealth } from './helpers/health';
import { USER_AGENT } from '../src/web/http';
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
const DOCUMENT_ID = '22222222-2222-4222-8222-2222222222d1';
const CHUNK_ID = '22222222-2222-4222-8222-2222222222c1';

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
          // As the web app sends it: only with a body.
          ...(init.body !== undefined && { 'content-type': 'application/json' }),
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
/** A whole tool call in one piece, then the end of a reply that calls tools. */
const toolCall = (id: string, name: string, args: unknown): string =>
  sse({
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
        finish_reason: null,
      },
    ],
  });
const callsFinish = sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });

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
    preferences: { custom_instructions: '', response_style: 'balanced', preferred_language: 'und' },
    ...overrides,
  };
}

/** A passage as hybrid_search_chunks returns it. */
const passageRow = (overrides: Record<string, unknown> = {}) => ({
  chunk_id: CHUNK_ID,
  document_id: DOCUMENT_ID,
  document_title: 'Library handbook',
  mime_type: 'application/pdf',
  language: 'en',
  ordinal: 0,
  content: 'The library opens at 9 am on weekdays and closes at 6 pm.',
  heading_path: 'Opening hours',
  page_start: 2,
  page_end: 2,
  flagged: false,
  similarity: null,
  ...overrides,
});

interface Backend {
  /** The answer of the chat model. */
  readonly answer?: (request: RecordedRequest) => Response;
  /** What begin_turn and begin_regenerate return. */
  readonly begin?: (request: RecordedRequest) => Response;
  /** What searching the documents returns: nothing, unless a test says. */
  readonly search?: (request: RecordedRequest) => Response;
  readonly title?: string;
  /** What saving a run's progress returns: the status it was given, unless a test says. */
  readonly checkpoint?: (request: RecordedRequest) => Response;
  /** What carrying a run on returns. */
  readonly resume?: (request: RecordedRequest) => Response;
  /** What counting a web search against the user's daily share returns. */
  readonly claim?: (request: RecordedRequest) => Response;
  /** The web outside the project and Groq: search providers and pages. */
  readonly web?: (request: RecordedRequest) => Response;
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
        case '/rest/v1/rpc/hybrid_search_chunks':
          return options.search?.(request) ?? json([]);
        case '/rest/v1/rpc/agent_checkpoint':
          return (
            options.checkpoint?.(request) ??
            json((bodyOf(request).p_run as { status: string }).status)
          );
        case '/rest/v1/rpc/resume_agent_run':
          return options.resume?.(request) ?? unexpected(request);
        case '/rest/v1/rpc/claim_web_search':
          return options.claim?.(request) ?? unexpected(request);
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
    return options.web?.(request) ?? unexpected(request);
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
    const thread = [
      { id: USER_MESSAGE_ID, parent_id: null, role: 'user', content: 'Hello', status: 'complete' },
      {
        id: 'a1',
        parent_id: USER_MESSAGE_ID,
        role: 'assistant',
        content: 'Hi!',
        status: 'complete',
      },
      {
        id: 'u2',
        parent_id: 'a1',
        role: 'user',
        content: 'How do tides work?',
        status: 'complete',
      },
    ];
    const requests = interceptFetch(
      backend(conversationId, {
        title: 'Ocean tides',
        begin: () => json(turnContext({ title: '', thread })),
      }),
    );

    const list = await events(await send(conversationId, 'How do tides work?')).rest();

    expect(list).toContainEqual({ type: 'title', title: 'Ocean tides' });
    // Named after the first message with a topic, fenced as data.
    const asked = requests.find(isTitleRequest);
    expect(asked?.body).toContain('How do tides work?');
    expect(asked?.body).not.toContain('Hello');
    const update = requests.find((request) => request.method === 'PATCH');
    expect(update?.url.searchParams.get('id')).toBe(`eq.${conversationId}`);
    expect(update?.url.searchParams.get('title')).toBe('eq.');
    expect(update?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(bodyOf(update)).toEqual({ title: 'Ocean tides' });
  });

  it('leaves a conversation of greetings unnamed, without a call', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId, { title: 'Friendly greeting' }));

    const list = await events(await send(conversationId)).rest();

    expect(requests.filter(isTitleRequest)).toEqual([]);
    expect(list.filter((event) => event.type === 'title')).toEqual([]);
    expect(requests.filter((request) => request.method === 'PATCH')).toEqual([]);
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

  it('says the turn crashed, ends the stream and closes the answer as failed (Phase 12)', async () => {
    // A bug's stand-in: saving the answer fails, and so does logging that, so the turn throws
    // before its last events.
    vi.spyOn(console, 'error').mockImplementation((entry: { message?: string }) => {
      if (entry.message === 'turn_not_saved') throw new Error('the log is broken');
    });
    const conversationId = crypto.randomUUID();
    const answer = backend(conversationId);
    let finalizing = 0;
    const requests = interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/rpc/finalize_turn' && (finalizing += 1) === 1) {
        return json({ message: 'the database is away' }, { status: 503 });
      }
      return answer(request);
    });

    const list = await events(await send(conversationId)).rest();

    expect(answerText(list)).toBe('Hello there.');
    expect(list.slice(-2)).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({ code: 'internal', retryable: true }) as unknown,
      },
      { type: 'done', status: 'error' },
    ]);
    const closed = rpc(requests, 'finalize_turn');
    expect(closed).toHaveLength(2);
    expect(bodyOf(closed[1])).toMatchObject({
      p_assistant_id: ASSISTANT_ID,
      p_content: '',
      p_status: 'error',
      p_usage: expect.objectContaining({ outcome: 'error', error_code: 'internal' }) as unknown,
    });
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

  describe("a breaker's test call the turn took and didn't use (known issue 16)", () => {
    // The side model, whose breaker is ready for its test call: the turn's snapshot takes it,
    // and the answer is written by another model.
    const SIDE = 'groq:openai/gpt-oss-20b';

    async function readyForProbe(): Promise<void> {
      const long = Date.now() - BREAKER.cooldownMs - 1_000;
      const failed = { model: SIDE, outcome: 'failed', at: long };
      await coordinator().report({ calls: [failed, failed, failed], settlements: [] });
    }

    /** Whether another turn may take the test call, once the turn's later work is done. */
    async function givenBack(): Promise<boolean> {
      for (let tries = 0; tries < 100; tries += 1) {
        const { models } = await coordinator().snapshot(['groq'], false);
        if (models.find((reading) => reading.id === SIDE)?.health.breaker === 'half_open') {
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    }

    it('gives it back once the answer is saved', async () => {
      await readyForProbe();
      const conversationId = crypto.randomUUID();
      const requests = interceptFetch(backend(conversationId));

      const list = await events(await send(conversationId)).rest();

      expect(list[0]).toMatchObject({ type: 'meta', model: { id: 'groq:openai/gpt-oss-120b' } });
      expect(list.at(-1)).toEqual({ type: 'done', status: 'complete' });
      expect(requests.filter((request) => request.url.href === GROQ_URL)).toHaveLength(1);
      expect(await givenBack()).toBe(true);
    });

    it('gives it back when the turn cannot start', async () => {
      await readyForProbe();
      const conversationId = crypto.randomUUID();
      interceptFetch(
        backend(conversationId, {
          begin: () => json({ code: 'P0001', message: 'daily_limit_reached' }, { status: 400 }),
        }),
      );

      expect((await send(conversationId)).status).toBe(429);
      expect(await givenBack()).toBe(true);
    });
  });

  it('says plainly when the database is away as the turn starts (Phase 12)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(
      backend(conversationId, {
        begin: () => json({ message: 'connection to server at 10.0.0.7 failed' }, { status: 503 }),
      }),
    );

    const response = await send(conversationId);

    expect(response.status).toBe(503);
    const body = ErrorEnvelopeSchema.parse(await response.json());
    expect(body.error).toMatchObject({
      message: 'The database is temporarily unavailable. Please try again.',
      retryable: true,
    });
    expect(body.error.traceId).toMatch(/^[0-9a-f]{32}$/);
    // Nothing was saved, and no model was asked.
    expect(rpc(requests, 'finalize_turn')).toEqual([]);
    expect(requests.filter((request) => request.url.href === GROQ_URL)).toEqual([]);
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

describe('pictures in a message', () => {
  const IMAGE_ID = '00000000-0000-4000-8000-0000000000a9';
  const PATH = `${USER_ID}/${IMAGE_ID}/image.png`;
  /** A real 300×7 PNG. */
  const PNG = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAASwAAAAHCAIAAAA9A+djAAAAM0lEQVR4nO3VMREAMAwDsbRAwh9KYRXGLxIB' +
        'T38+b3eAzg23ARFCzxNCTIQQEyHERAjT+sq9ARIxt/wsAAAAAElFTkSuQmCC',
    ),
    (c) => c.charCodeAt(0),
  );
  const asking = (attachments: unknown) =>
    JSON.stringify({ content: 'What is this?', parentId: null, attachments });

  it('sends the pictures, reads them for the prompt, and says when no model can see', async () => {
    const conversationId = crypto.randomUUID();
    const thread = [
      {
        id: USER_MESSAGE_ID,
        parent_id: null,
        role: 'user',
        content: 'What is this?',
        status: 'complete',
        images: [{ id: IMAGE_ID, mime_type: 'image/png', width: 300, height: 7 }],
      },
    ];
    const answer = backend(conversationId, { begin: () => json(turnContext({ thread })) });
    const requests = interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/attachments') {
        return json([
          { id: IMAGE_ID, storage_path: PATH, mime_type: 'image/png', size_bytes: 108 },
        ]);
      }
      if (request.url.pathname === `/storage/v1/object/authenticated/attachments/${PATH}`) {
        return new Response(PNG, { status: 206 });
      }
      return answer(request);
    });

    const response = await call(`/${conversationId}/messages`, {
      method: 'POST',
      body: asking([IMAGE_ID]),
    });

    expect(response.status).toBe(200);
    const list = await events(response).rest();
    // Groq's models can't see, and no other is set up here.
    expect(list).toContainEqual(
      expect.objectContaining({
        type: 'error',
        error: expect.objectContaining({ message: NO_VISION_MODEL }) as unknown,
      }),
    );
    const [begin] = rpc(requests, 'begin_turn');
    expect(bodyOf(begin)).toMatchObject({ p_attachment_ids: [IMAGE_ID] });
    // Which pictures, as the user (Row Level Security); their files with the secret key.
    const rows = requests.find((request) => request.url.pathname === '/rest/v1/attachments');
    expect(rows?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(rows?.url.searchParams.get('id')).toBe(`in.(${IMAGE_ID})`);
    const file = requests.find((request) => request.url.pathname.includes('/attachments/'));
    expect(file?.headers.get('apikey')).toBe('sb_secret_test');
    expect(file?.headers.get('range')).toBe('bytes=0-107');
    expect(requests.filter((request) => request.url.href === GROQ_URL)).toEqual([]);
  });

  it.each([
    ['five pictures', Array.from({ length: 5 }, () => crypto.randomUUID())],
    ['one twice', [IMAGE_ID, IMAGE_ID]],
    ['an id that is no id', ['picture.png']],
  ])('refuses %s before anything is saved', async (_case, attachments) => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));
    const response = await call(`/${conversationId}/messages`, {
      method: 'POST',
      body: asking(attachments),
    });
    expect(response.status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it('explains a picture that isn’t ready, or isn’t the user’s', async () => {
    const conversationId = crypto.randomUUID();
    interceptFetch(
      backend(conversationId, {
        begin: () =>
          json({ code: 'P0002', message: 'attachment_not_found', details: null }, { status: 404 }),
      }),
    );
    const response = await call(`/${conversationId}/messages`, {
      method: 'POST',
      body: asking([IMAGE_ID]),
    });
    expect(response.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(IMAGES_NOT_FOUND);
  });
});

describe('answers from documents (Docs in the message box)', () => {
  const ask = (conversationId: string, documents: unknown, content = 'When does it open?') =>
    call(`/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, parentId: null, documents }),
    });

  it('answers from the chosen documents, with the citations checked and saved', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(
      backend(conversationId, {
        search: () => json([passageRow()]),
        answer: (request) =>
          groqAnswer(
            [
              delta('The library opens at 9 am on weekdays [1].'),
              delta(' It also lends laptops [2].'),
              finish,
              usage(400, 20),
              DONE,
            ],
            request,
          ),
      }),
    );

    const list = await events(
      await ask(conversationId, { scope: 'chosen', documentIds: [DOCUMENT_ID] }),
    ).rest();

    // The search looks only in the chosen document, as the user (Row Level Security).
    const [search] = rpc(requests, 'hybrid_search_chunks');
    expect(search?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(bodyOf(search)).toEqual({
      p_query_text: 'When does it open?',
      p_match_count: 20,
      p_document_ids: [DOCUMENT_ID],
      p_kb_ids: [],
    });
    // The passage is in the prompt, fenced as data, with its number and where it is from.
    const [prompt] = requests.filter(
      (request) => request.url.href === GROQ_URL && !isTitleRequest(request),
    );
    expect(prompt?.body).toContain('[1] Library handbook · PDF, page 2 · Opening hours');
    expect(prompt?.body).toContain('The library opens at 9 am on weekdays and closes at 6 pm.');
    // [2] matched no passage: it is taken out of the answer, which is saved without it.
    const saved = 'The library opens at 9 am on weekdays [1]. It also lends laptops.';
    expect(list.filter((event) => event.type !== 'delta').map((event) => event.type)).toEqual([
      'meta',
      'revised',
      'citations',
      'checks',
      'usage',
      'done',
    ]);
    expect(list.find((event) => event.type === 'revised')).toEqual({
      type: 'revised',
      content: saved,
    });
    expect(list.find((event) => event.type === 'citations')).toEqual({
      type: 'citations',
      citations: [
        {
          n: 1,
          sourceType: 'chunk',
          title: 'Library handbook',
          documentId: DOCUMENT_ID,
          page: 2,
          passage: 0,
          snippet: 'The library opens at 9 am on weekdays and closes at 6 pm.',
          verified: true,
        },
      ],
    });
    // Workers AI is off here: the message has no embedding, so the search matched words only.
    const words = {
      id: 'search',
      label: 'Searched by words only: the search by meaning was unavailable',
      status: 'warn',
    };
    const checks = [
      words,
      { id: 'sources', label: '1 passage from 1 document', status: 'info' },
      { id: 'citations', label: '1 of 1 citation checked against their passages', status: 'pass' },
      { id: 'invented', label: 'Removed 1 citation that matched no passage', status: 'warn' },
    ];
    expect(list.find((event) => event.type === 'checks')).toEqual({ type: 'checks', checks });
    const [finalize] = rpc(requests, 'finalize_turn');
    expect(bodyOf(finalize)).toMatchObject({
      p_content: saved,
      p_citations: [
        {
          source_type: 'chunk',
          chunk_id: CHUNK_ID,
          ordinal: 1,
          title: 'Library handbook',
          quote: 'The library opens at 9 am on weekdays and closes at 6 pm.',
          verified: true,
        },
      ],
      p_checks: { items: checks },
      // The conversation now holds private context (ADR-016).
      p_private_context: true,
    });
  });

  it('says a citation of a passage in another language is not checked, and saves it so', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(
      backend(conversationId, {
        search: () =>
          json([
            // In Spanish, which the document's language says: its text is too short to tell.
            passageRow({
              language: 'es',
              document_title: 'Horario',
              heading_path: null,
              content: 'La biblioteca abre a las 9 de la mañana entre semana.',
            }),
          ]),
        answer: (request) =>
          groqAnswer(
            [
              delta('Good question. The library is a quiet place where the members of the club '),
              delta('can read, study and borrow books during the week. '),
              delta('The library opens at 9 am on weekdays [1].'),
              finish,
              usage(400, 20),
              DONE,
            ],
            request,
          ),
      }),
    );

    const list = await events(
      await ask(conversationId, { scope: 'chosen', documentIds: [DOCUMENT_ID] }),
    ).rest();

    const citations = list.find((event) => event.type === 'citations');
    expect(citations).toMatchObject({ citations: [{ n: 1, verified: null }] });
    const checks = list.find((event) => event.type === 'checks');
    expect(checks).toMatchObject({
      checks: expect.arrayContaining([
        { id: 'citations', label: '1 citation in another language, not checked', status: 'info' },
      ]) as unknown,
    });
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_citations: [{ ordinal: 1, chunk_id: CHUNK_ID, verified: null }],
    });
  });

  it('searches all documents, and says when nothing in them is about the message', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const list = await events(await ask(conversationId, { scope: 'all' })).rest();

    expect(bodyOf(rpc(requests, 'hybrid_search_chunks')[0])).toEqual({
      p_query_text: 'When does it open?',
      p_match_count: 20,
    });
    const [prompt] = requests.filter(
      (request) => request.url.href === GROQ_URL && !isTitleRequest(request),
    );
    expect(prompt?.body).toContain('nothing in them is about the latest message');
    expect(list.find((event) => event.type === 'checks')).toEqual({
      type: 'checks',
      checks: [
        {
          id: 'search',
          label: 'Searched by words only: the search by meaning was unavailable',
          status: 'warn',
        },
        { id: 'sources', label: 'Nothing in your documents is about this', status: 'info' },
      ],
    });
    expect(list.some((event) => event.type === 'citations')).toBe(false);
    // Nothing from the documents reached the prompt: the conversation stays as it was.
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({ p_private_context: false });
  });

  it('answers without the documents when they cannot be searched, and says so', async () => {
    const conversationId = crypto.randomUUID();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    interceptFetch(
      backend(conversationId, {
        search: () => json({ code: '57014', message: 'canceling statement' }, { status: 500 }),
      }),
    );

    const list = await events(await ask(conversationId, { scope: 'all' })).rest();

    expect(answerText(list)).toBe('Hello there.');
    expect(list.find((event) => event.type === 'checks')).toEqual({
      type: 'checks',
      checks: [{ id: 'sources', label: 'Your documents couldn’t be searched', status: 'warn' }],
    });
    expect(logged(warn).some((line) => line.includes('document_search_failed'))).toBe(true);
  });

  it('searches nothing without Docs, and refuses a choice of no documents', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    await events(await send(conversationId)).rest();
    const none = await ask(conversationId, { scope: 'chosen' });
    const unknown = await ask(conversationId, { scope: 'web' });

    expect(rpc(requests, 'hybrid_search_chunks')).toHaveLength(0);
    expect(none.status).toBe(400);
    expect(unknown.status).toBe(400);
  });
});

describe('answers from the web (Web in the message box)', () => {
  const WIKIPEDIA_SEARCH = 'https://en.wikipedia.org/w/rest.php/v1/search/page';
  const online = (conversationId: string, content: string, web: unknown = true) =>
    call(`/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, parentId: null, web }),
    });
  /** Wikipedia's page search, as it answers: the matching words marked in the excerpt. */
  const wikipedia = (request: RecordedRequest): Response =>
    `${request.url.origin}${request.url.pathname}` === WIKIPEDIA_SEARCH
      ? json({
          pages: [
            {
              key: 'Moon',
              title: 'Moon',
              description: 'Natural satellite of Earth',
              excerpt:
                'The <span class="searchmatch">Moon</span> is Earth’s only natural satellite.',
            },
          ],
        })
      : unexpected(request);
  const offered = (request: RecordedRequest | undefined): string[] =>
    ((bodyOf(request).tools ?? []) as { function: { name: string } }[]).map(
      (tool) => tool.function.name,
    );
  const answers = (requests: readonly RecordedRequest[]) =>
    requests.filter((request) => request.url.href === GROQ_URL && !isTitleRequest(request));

  it('searches the web, counting the search, and saves the pages the answer cites', async () => {
    const conversationId = crypto.randomUUID();
    const message = 'Does Earth have more than one moon?';
    let replies = 0;
    const requests = interceptFetch(
      backend(conversationId, {
        begin: () =>
          json(
            turnContext({
              thread: [
                {
                  id: USER_MESSAGE_ID,
                  parent_id: null,
                  role: 'user',
                  content: message,
                  status: 'complete',
                },
              ],
            }),
          ),
        answer: (request) => {
          replies += 1;
          return replies === 1
            ? groqAnswer(
                [toolCall('call_1', 'search_web', { query: 'moons of Earth' }), callsFinish, DONE],
                request,
              )
            : groqAnswer(
                [delta('No: the Moon is Earth’s only natural satellite [1].'), finish, DONE],
                request,
              );
        },
        claim: () => json(14),
        web: wikipedia,
      }),
    );

    const list = await events(await online(conversationId, message)).rest();

    expect(list.at(-1)).toEqual({ type: 'done', status: 'complete' });
    expect(offered(answers(requests)[0])).toEqual(
      expect.arrayContaining(['search_web', 'read_web_page']),
    );
    // The search counted against the verified user's share first, with the secret key.
    const [claim] = rpc(requests, 'claim_web_search');
    expect(claim?.headers.get('apikey')).toBe('sb_secret_test');
    expect(bodyOf(claim)).toEqual({ p_owner_id: USER_ID });
    // Then Wikipedia, asked as an anonymous client, with only the model's query.
    const search = requests.find(
      (request) => `${request.url.origin}${request.url.pathname}` === WIKIPEDIA_SEARCH,
    );
    expect(search?.url.searchParams.get('q')).toBe('moons of Earth');
    // It names the app and its public address, as Wikimedia asks, and nothing of the person.
    const agent = search?.headers.get('user-agent') ?? '';
    expect(agent).toBe(USER_AGENT);
    expect(agent).not.toContain(USER_ID);
    expect(agent).not.toMatch(/@|sb_|Bearer/);
    expect(search?.headers.get('authorization')).toBeNull();
    expect(requests.indexOf(claim ?? requests[0]!)).toBeLessThan(
      requests.indexOf(search ?? requests[0]!),
    );
    // The page cited is saved by its address, checked; web pages are no private context.
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_citations: [
        {
          source_type: 'web',
          url: 'https://en.wikipedia.org/wiki/Moon',
          ordinal: 1,
          title: 'Moon',
          verified: true,
        },
      ],
      p_private_context: false,
    });
    expect(list.find((event) => event.type === 'citations')).toMatchObject({
      citations: [{ n: 1, sourceType: 'web', url: 'https://en.wikipedia.org/wiki/Moon' }],
    });
  });

  it('tells the model when the user’s searches for today are used up', async () => {
    const conversationId = crypto.randomUUID();
    let replies = 0;
    const requests = interceptFetch(
      backend(conversationId, {
        answer: (request) => {
          replies += 1;
          return replies === 1
            ? groqAnswer(
                [toolCall('call_1', 'search_web', { query: 'moons of Earth' }), callsFinish, DONE],
                request,
              )
            : groqAnswer([delta('Web search is back tomorrow.'), finish, DONE], request);
        },
        claim: () =>
          json(
            { code: 'P0001', message: 'web_search_limit_reached', details: null, hint: null },
            { status: 400 },
          ),
      }),
    );

    const list = await events(await online(conversationId, 'Does Earth have two moons?')).rest();

    expect(list.at(-1)).toEqual({ type: 'done', status: 'complete' });
    // Nothing was searched, and the model was told why.
    expect(
      requests.filter((request) => request.url.hostname.endsWith('wikipedia.org')),
    ).toHaveLength(0);
    expect(JSON.stringify(bodyOf(answers(requests)[1]).messages)).toContain(
      'web searches for today are used up',
    );
  });

  it('offers no web tool without Web, and refuses a Web switch that is not one', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    await events(await send(conversationId, 'What is the latest news about the Moon?')).rest();
    const odd = await online(conversationId, 'Hello', 'yes');

    expect(offered(answers(requests)[0])).not.toContain('search_web');
    expect(odd.status).toBe(400);
    expect(rpc(requests, 'claim_web_search')).toHaveLength(0);
  });

  it('writes a new answer with Web on when asked', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const response = await call(`/${conversationId}/messages/${OLD_ANSWER_ID}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({ web: true }),
    });

    expect((await events(response).rest()).at(-1)).toEqual({ type: 'done', status: 'complete' });
    expect(offered(answers(requests)[0])).toEqual(
      expect.arrayContaining(['search_web', 'read_web_page']),
    );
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
    expect(rpc(requests, 'hybrid_search_chunks')).toHaveLength(0);
  });

  it('writes the new answer from documents when asked, searching for the question', async () => {
    const conversationId = crypto.randomUUID();
    const requests = interceptFetch(backend(conversationId));

    const response = await call(`/${conversationId}/messages/${OLD_ANSWER_ID}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({ documents: { scope: 'chosen', knowledgeBaseIds: [DOCUMENT_ID] } }),
    });
    const refused = await call(`/${conversationId}/messages/${OLD_ANSWER_ID}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({ documents: { scope: 'all' }, extra: true }),
    });

    expect((await events(response).rest()).at(-1)).toEqual({ type: 'done', status: 'complete' });
    // The question is the one the saved thread ends with.
    expect(bodyOf(rpc(requests, 'hybrid_search_chunks')[0])).toEqual({
      p_query_text: 'Hello',
      p_match_count: 20,
      p_document_ids: [],
      p_kb_ids: [DOCUMENT_ID],
    });
    expect(refused.status).toBe(400);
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
      url?: string | null;
      title?: string | null;
      quote?: string | null;
      verified?: boolean | null;
      document_chunks?: {
        document_id: string;
        page_start: number | null;
        ordinal: number;
      } | null;
      memory_items: { id: string; kind: string; content: string } | null;
    }[] = [],
    checks: unknown = null,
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
    checks,
    message_feedback: feedback,
    message_attachments: [] as unknown[],
    message_citations: citations.map((citation) => ({
      url: null,
      title: null,
      quote: null,
      verified: false,
      document_chunks: null,
      ...citation,
    })),
    agent_runs: [] as unknown[],
  });
  const checks = [
    { id: 'sources', label: '2 passages from 1 document', status: 'info' },
    { id: 'citations', label: '1 of 2 citations checked against their passages', status: 'warn' },
  ];
  const MEMORY_A = '00000000-0000-4000-8000-0000000000e1';
  const IMAGE_A = '00000000-0000-4000-8000-0000000000a1';
  const IMAGE_B = '00000000-0000-4000-8000-0000000000a2';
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
          row(
            ASSISTANT_ID,
            USER_MESSAGE_ID,
            'assistant',
            2,
            { rating: 1, reason: null },
            null,
            [
              {
                ordinal: 102,
                source_type: 'memory',
                memory_items: { id: MEMORY_B, kind: 'fact', content: 'Has a dog named Bruno' },
              },
              // A passage whose document was deleted: no link, title or quote.
              { ordinal: 3, source_type: 'chunk', memory_items: null },
              {
                ordinal: 2,
                source_type: 'chunk',
                title: 'Notes.txt',
                quote: 'Bring your card.',
                document_chunks: { document_id: DOCUMENT_ID, page_start: null, ordinal: 5 },
                memory_items: null,
              },
              {
                ordinal: 101,
                source_type: 'memory',
                memory_items: {
                  id: MEMORY_A,
                  kind: 'preference',
                  content: 'Prefers short answers',
                },
              },
              {
                ordinal: 1,
                source_type: 'chunk',
                title: 'Library handbook',
                quote: 'The library opens at 9 am.',
                verified: true,
                document_chunks: { document_id: DOCUMENT_ID, page_start: 2, ordinal: 1 },
                memory_items: null,
              },
              { ordinal: 103, source_type: 'memory', memory_items: null },
              {
                ordinal: 4,
                source_type: 'web',
                url: 'https://en.wikipedia.org/wiki/Moon',
                title: 'Moon',
                quote: 'The Moon is Earth’s only natural satellite.',
                verified: true,
                memory_items: null,
              },
              // Not checked: the passage is in another language than the answer.
              {
                ordinal: 5,
                source_type: 'chunk',
                title: 'Pustika',
                quote: 'पुस्तकालय सुबह 9 बजे खुलता है।',
                verified: null,
                document_chunks: { document_id: DOCUMENT_ID, page_start: 3, ordinal: 7 },
                memory_items: null,
              },
            ],
            { items: checks },
          ),
          row(
            OLD_ANSWER_ID,
            USER_MESSAGE_ID,
            'assistant',
            1,
            { rating: -1, reason: 'incorrect' },
            { from: 'workers-ai:@cf/openai/gpt-oss-120b', reason: 'rate_limited' },
          ),
          {
            ...row(USER_MESSAGE_ID, null, 'user', 0),
            // Its pictures, in no order; one whose row is hidden is left out.
            message_attachments: [
              {
                position: 1,
                attachments: { id: IMAGE_B, mime_type: 'image/png', width: 64, height: 32 },
              },
              { position: 2, attachments: null },
              {
                position: 0,
                attachments: { id: IMAGE_A, mime_type: 'image/jpeg', width: 1280, height: 960 },
              },
            ],
          },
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
    expect(list.messages[0]?.images).toEqual([
      { id: IMAGE_A, mimeType: 'image/jpeg', width: 1280, height: 960 },
      { id: IMAGE_B, mimeType: 'image/png', width: 64, height: 32 },
    ]);
    expect(list.messages[1]?.images).toEqual([]);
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
    // The passages it cited, by their [n], and what was checked.
    expect(list.messages[2]?.citations).toEqual([
      {
        n: 1,
        sourceType: 'chunk',
        title: 'Library handbook',
        documentId: DOCUMENT_ID,
        page: 2,
        passage: 1,
        snippet: 'The library opens at 9 am.',
        verified: true,
      },
      {
        n: 2,
        sourceType: 'chunk',
        title: 'Notes.txt',
        documentId: DOCUMENT_ID,
        passage: 5,
        snippet: 'Bring your card.',
        verified: false,
      },
      { n: 3, sourceType: 'chunk', title: '', snippet: '', verified: false },
      // A web page, by its address.
      {
        n: 4,
        sourceType: 'web',
        title: 'Moon',
        url: 'https://en.wikipedia.org/wiki/Moon',
        snippet: 'The Moon is Earth’s only natural satellite.',
        verified: true,
      },
      {
        n: 5,
        sourceType: 'chunk',
        title: 'Pustika',
        documentId: DOCUMENT_ID,
        page: 3,
        passage: 7,
        snippet: 'पुस्तकालय सुबह 9 बजे खुलता है।',
        verified: null,
      },
    ]);
    expect(list.messages[2]?.checks).toEqual(checks);
    expect(list.messages[1]).toMatchObject({ citations: [], checks: [] });

    const query = requests.find((request) => request.url.pathname === '/rest/v1/messages');
    expect(query?.url.searchParams.get('conversation_id')).toBe(`eq.${conversationId}`);
    expect(query?.url.searchParams.get('role')).toBe('in.(user,assistant)');
    expect(query?.url.searchParams.get('order')).toBe('created_at.desc,id.desc');
    expect(query?.url.searchParams.get('limit')).toBe('500');
    expect(query?.url.searchParams.get('select')).toContain('message_feedback(rating,reason)');
    expect(query?.url.searchParams.get('select')).toContain(
      'message_attachments(position,attachments(id,mime_type,width,height))',
    );
    expect(query?.url.searchParams.get('select')).toContain(
      'message_citations(ordinal,source_type,url,title,quote,verified,' +
        'document_chunks(document_id,page_start,ordinal),memory_items(id,kind,content))',
    );
    expect(query?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(list.messages.map((message) => message.run)).toEqual([null, null, null]);
  });

  it('returns the task that wrote an answer, with its steps in order', async () => {
    const runId = '22222222-2222-4222-8222-2222222222f1';
    const step = (fields: Record<string, unknown>) => ({
      kind: 'tool',
      tool_id: null,
      tool_name: null,
      summary: null,
      action: null,
      input: {},
      output: null,
      error: null,
      latency_ms: null,
      ...fields,
    });
    const answer = {
      ...row(ASSISTANT_ID, USER_MESSAGE_ID, 'assistant', 1),
      status: 'streaming',
      agent_runs: [
        {
          id: runId,
          status: 'awaiting_approval',
          created_at: '2026-12-11T10:01:00.5+00:00',
          tool_executions: [
            step({
              step: 2,
              tool_id: 'save_memory',
              status: 'awaiting_approval',
              action: 'Save to your memory: “Prefers tea”',
              input: { content: 'Prefers tea' },
            }),
            step({ step: 0, kind: 'plan', status: 'succeeded', output: { steps: ['Add up'] } }),
            step({
              step: 1,
              tool_id: 'calculator',
              status: 'succeeded',
              summary: 'Calculated 2 + 2 = 4',
              input: { expression: '2 + 2' },
              output: { value: '4' },
              latency_ms: 3,
            }),
            // A call to a name that is no tool keeps the name the model called.
            step({
              step: 3,
              tool_name: 'weather',
              status: 'failed',
              error: 'There is no tool called “weather”.',
            }),
          ],
        },
      ],
    };
    const requests = interceptFetch((request) => {
      if (request.url.pathname === '/rest/v1/conversations') {
        return json([{ active_leaf_id: ASSISTANT_ID }]);
      }
      if (request.url.pathname === '/rest/v1/messages') {
        return json([answer, row(USER_MESSAGE_ID, null, 'user', 0)]);
      }
      return unexpected(request);
    });

    const response = await call(`/${crypto.randomUUID()}/messages`);

    expect(response.status).toBe(200);
    const list = MessageListSchema.parse(await response.json());
    expect(list.messages[0]?.run).toBeNull();
    expect(list.messages[1]?.run).toEqual({
      id: runId,
      status: 'awaiting_approval',
      steps: [
        { step: 0, kind: 'plan', status: 'succeeded', output: { steps: ['Add up'] } },
        {
          step: 1,
          kind: 'tool',
          tool: 'calculator',
          status: 'succeeded',
          summary: 'Calculated 2 + 2 = 4',
          input: { expression: '2 + 2' },
          output: { value: '4' },
          latencyMs: 3,
        },
        {
          step: 2,
          kind: 'tool',
          tool: 'save_memory',
          status: 'awaiting_approval',
          action: 'Save to your memory: “Prefers tea”',
          input: { content: 'Prefers tea' },
        },
        {
          step: 3,
          kind: 'tool',
          tool: 'weather',
          status: 'failed',
          error: 'There is no tool called “weather”.',
        },
      ],
    });
    const query = requests.find((request) => request.url.pathname === '/rest/v1/messages');
    expect(query?.url.searchParams.get('select')).toContain(
      'agent_runs(id,status,created_at,tool_executions(step,kind,tool_id,tool_name,status,' +
        'summary,action,input,output,error,latency_ms))',
    );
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

describe('agent runs through the API', () => {
  /** The thread of a new conversation whose first message is `content`. */
  const askedIn = (content: string) =>
    turnContext({
      thread: [{ id: USER_MESSAGE_ID, parent_id: null, role: 'user', content, status: 'complete' }],
    });
  const groqCalls = (requests: readonly RecordedRequest[]) =>
    requests.filter((request) => request.url.href === GROQ_URL);

  it('streams a task’s steps and its answer, and saves its trace with the answer', async () => {
    const conversationId = crypto.randomUUID();
    const message = 'What is 15% of 347?';
    let replies = 0;
    const requests = interceptFetch(
      backend(conversationId, {
        begin: () => json(askedIn(message)),
        answer: (request) => {
          replies += 1;
          return replies === 1
            ? groqAnswer(
                [toolCall('call_1', 'calculator', { expression: '0.15 * 347' }), callsFinish, DONE],
                request,
              )
            : groqAnswer([delta('15% of 347 is 52.05.'), finish, usage(900, 9), DONE], request);
        },
      }),
    );

    const list = await events(await send(conversationId, message)).rest();

    const steps = list.flatMap((event) => (event.type === 'step' ? [event] : []));
    expect(steps.map((step) => [step.step, step.kind, step.status])).toEqual([
      [0, 'tool', 'running'],
      [0, 'tool', 'succeeded'],
      [1, 'check', 'succeeded'],
    ]);
    expect(answerText(list)).toBe('15% of 347 is 52.05.');
    expect(list.at(-1)).toEqual({ type: 'done', status: 'complete' });

    // The model was offered the calculator, and read its result as a tool message.
    const groq = groqCalls(requests);
    expect(bodyOf(groq[0])).toMatchObject({
      tools: [{ type: 'function', function: { name: 'calculator' } }],
    });
    expect(bodyOf(groq[1]).messages).toContainEqual(
      expect.objectContaining({ role: 'tool', tool_call_id: 'call_1' }),
    );
    // The trace is saved with the secret key, for the verified user, before the answer.
    const [checkpoint] = rpc(requests, 'agent_checkpoint');
    expect(checkpoint?.headers.get('apikey')).toBe('sb_secret_test');
    expect(bodyOf(checkpoint)).toMatchObject({
      p_owner_id: USER_ID,
      p_run_id: steps[0]?.runId,
      p_run: {
        status: 'succeeded',
        conversation_id: conversationId,
        message_id: ASSISTANT_ID,
        goal: message,
        tool_calls: 1,
      },
      p_steps: [
        { step: 0, kind: 'tool', tool: 'calculator', status: 'succeeded' },
        { step: 1, kind: 'check', status: 'succeeded' },
      ],
    });
    expect(requests.indexOf(checkpoint ?? requests[0]!)).toBeLessThan(
      requests.indexOf(rpc(requests, 'finalize_turn')[0] ?? requests[0]!),
    );
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_content: '15% of 347 is 52.05.',
      p_status: 'complete',
    });
  });

  it('carries on a paused task in a new request, from where it was saved', async () => {
    const conversationId = crypto.randomUUID();
    const message = 'Work out 1 * 2, 2 * 2, 3 * 2 and 4 * 2.';
    let replies = 0;
    let saved: { runId: string; run: Record<string, unknown> } | undefined;
    const requests = interceptFetch(
      backend(conversationId, {
        begin: () => json(askedIn(message)),
        answer: (request) => {
          replies += 1;
          const n = String(replies);
          return replies <= 4
            ? groqAnswer(
                [
                  toolCall(`call_${n}`, 'calculator', { expression: `${n} * 2` }),
                  callsFinish,
                  DONE,
                ],
                request,
              )
            : groqAnswer([delta('They are 2, 4, 6 and 8.'), finish, DONE], request);
        },
        checkpoint: (request) => {
          const body = bodyOf(request);
          const run = body.p_run as Record<string, unknown>;
          saved = { runId: String(body.p_run_id), run };
          return json(run.status);
        },
        // What resume_agent_run returns: the run as it was saved, and its turn's context.
        resume: () =>
          json({
            run: {
              id: saved?.runId,
              message_id: ASSISTANT_ID,
              goal: message,
              state: saved?.run.state,
              passage_ids: saved?.run.passage_ids ?? [],
              memory_ids: saved?.run.memory_ids ?? [],
              trace_id: saved?.run.trace_id,
            },
            decided: null,
            passages: [],
            context: { ...askedIn(message), memories: [] },
          }),
      }),
    );

    const first = await events(await send(conversationId, message)).rest();

    const runId = saved?.runId ?? '';
    expect(first.slice(-2)).toEqual([
      { type: 'continue', runId },
      { type: 'done', status: 'paused' },
    ]);
    expect(saved?.run).toMatchObject({ status: 'paused', tool_calls: 4 });
    expect(rpc(requests, 'finalize_turn')).toEqual([]);

    const response = await call(`/${conversationId}/runs/${runId}`, { method: 'POST' });

    expect(response.status).toBe(200);
    const rest = await events(response).rest();
    expect(answerText(rest)).toBe('They are 2, 4, 6 and 8.');
    expect(rest.at(-1)).toEqual({ type: 'done', status: 'complete' });
    const [resume] = rpc(requests, 'resume_agent_run');
    expect(resume?.headers.get('apikey')).toBe('sb_secret_test');
    expect(bodyOf(resume)).toEqual({
      p_owner_id: USER_ID,
      p_conversation_id: conversationId,
      p_run_id: runId,
    });
    // The fifth reply read the four results the first request saved.
    const fifth = bodyOf(groqCalls(requests)[4]).messages as { role: string }[];
    expect(fifth.filter((entry) => entry.role === 'tool')).toHaveLength(4);
    expect(bodyOf(rpc(requests, 'finalize_turn')[0])).toMatchObject({
      p_content: 'They are 2, 4, 6 and 8.',
      p_status: 'complete',
    });
  });

  it('refuses to carry on a task that is not the caller’s, or not waiting for this', async () => {
    const conversationId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    let answer = (): Response =>
      json({ code: 'P0002', message: 'run_not_found', details: null, hint: null }, { status: 400 });
    const requests = interceptFetch((request) =>
      request.url.pathname === '/rest/v1/rpc/resume_agent_run' ? answer() : unexpected(request),
    );
    const resume = (body?: unknown) =>
      call(`/${conversationId}/runs/${runId}`, {
        method: 'POST',
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });

    const missing = await resume({ decision: 'approve' });
    expect(missing.status).toBe(404);
    expect(ErrorEnvelopeSchema.parse(await missing.json()).error.message).toBe(RUN_NOT_FOUND);
    expect(bodyOf(rpc(requests, 'resume_agent_run')[0])).toEqual({
      p_owner_id: USER_ID,
      p_conversation_id: conversationId,
      p_run_id: runId,
      p_decision: 'approve',
    });

    answer = () =>
      json(
        { code: 'P0001', message: 'decision_required', details: null, hint: null },
        { status: 400 },
      );
    const undecided = await resume();
    expect(undecided.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await undecided.json()).error.message).toBe(
      'This task is waiting for your decision: approve or deny it.',
    );

    // A decision it can't read never reaches the database.
    const before = rpc(requests, 'resume_agent_run').length;
    const garbled = await resume({ decision: 'maybe' });
    expect(garbled.status).toBe(400);
    expect(rpc(requests, 'resume_agent_run')).toHaveLength(before);
  });
});
