import { encodeSseEvent } from '@nexus/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fetchUsage, UNREADABLE_REPLY } from '@/lib/api';
import {
  clearRating,
  continueRun,
  createConversation,
  fetchModels,
  rateAnswer,
  regenerateAnswer,
  saveActiveLeaf,
  searchConversations,
  sendMessage,
  stopAnswer,
  updateConversation,
} from '@/lib/chat/api';

// Stands in for the Supabase Auth client: only the session calls the API helper makes.
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ authClient: () => auth }));

const session = (token: string) => ({ data: { session: { access_token: token } }, error: null });

const CONVERSATION = '00000000-0000-4000-8000-000000000001';
const ANSWER = '00000000-0000-4000-8000-0000000000a1';
const base = `/api/v1/conversations/${CONVERSATION}`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const eventStream = () =>
  new Response(encodeSseEvent({ type: 'done', status: 'complete' }), {
    headers: { 'content-type': 'text/event-stream' },
  });

/** A fetch that never answers, and fails as fetch does once its signal aborts. */
const neverAnswers = (init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const { signal } = init;
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    signal?.addEventListener('abort', () => {
      reject(signal.reason as Error);
    });
  });

const refusal = (status: number, code: string, message: string) =>
  json({ error: { code, message, traceId: 't1', retryable: status >= 500 } }, status);

interface Call {
  url: string;
  init: RequestInit;
}

/** Replaces fetch with one that answers with `responses`, in order, and records each call. */
function answerWith(...responses: ((init: RequestInit) => Response | Promise<Response>)[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[calls.length - 1];
    if (!next) throw new Error(`Unexpected request ${String(calls.length)} to ${url}`);
    return Promise.resolve(next(init));
  });
  return calls;
}

const header = (call: Call | undefined, name: string) =>
  (call?.init.headers as Record<string, string> | undefined)?.[name];

beforeEach(() => {
  auth.getSession.mockResolvedValue(session('token-1'));
  auth.refreshSession.mockResolvedValue(session('token-2'));
  auth.signOut.mockResolvedValue({ error: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sendMessage and regenerateAnswer', () => {
  it('post as the signed-in user and return the open stream', async () => {
    const calls = answerWith(eventStream, eventStream);
    const message = { content: 'Hi', parentId: null };

    const sent = await sendMessage(CONVERSATION, message, new AbortController().signal);
    await regenerateAnswer(CONVERSATION, ANSWER, new AbortController().signal);

    expect(sent.headers.get('content-type')).toBe('text/event-stream');
    expect(calls.map((call) => [call.url, call.init.method])).toEqual([
      [`${base}/messages`, 'POST'],
      [`${base}/messages/${ANSWER}/regenerate`, 'POST'],
    ]);
    expect(header(calls[0], 'accept')).toBe('text/event-stream');
    expect(header(calls[0], 'authorization')).toBe('Bearer token-1');
    expect(header(calls[0], 'content-type')).toBe('application/json');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual(message);
    expect(calls[1]?.init.body).toBeUndefined();
    expect(header(calls[1], 'content-type')).toBeUndefined();
  });

  it('send the documents to answer from only when Docs is on', async () => {
    const calls = answerWith(eventStream, eventStream);
    const documents = { scope: 'all' } as const;

    await regenerateAnswer(CONVERSATION, ANSWER, new AbortController().signal, { documents });
    await regenerateAnswer(CONVERSATION, ANSWER, new AbortController().signal, {});

    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ documents });
    expect(header(calls[0], 'content-type')).toBe('application/json');
    expect(calls[1]?.init.body).toBeUndefined();
  });

  it("carries an answer's task on, with the user's decision or with none", async () => {
    const calls = answerWith(eventStream, eventStream);
    const run = '00000000-0000-4000-8000-0000000000f1';

    await continueRun(CONVERSATION, run, new AbortController().signal, 'approve');
    await continueRun(CONVERSATION, run, new AbortController().signal);

    expect(calls.map((call) => [call.url, call.init.method])).toEqual([
      [`${base}/runs/${run}`, 'POST'],
      [`${base}/runs/${run}`, 'POST'],
    ]);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ decision: 'approve' });
    expect(header(calls[0], 'accept')).toBe('text/event-stream');
    expect(calls[1]?.init.body).toBeUndefined();
    expect(header(calls[1], 'content-type')).toBeUndefined();
  });

  it("throws the server's reason when it refuses to start an answer", async () => {
    answerWith(() => refusal(409, 'conflict', 'An answer is already being written.'));

    const failure = await sendMessage(
      CONVERSATION,
      { content: 'Hi', parentId: null },
      new AbortController().signal,
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({
      status: 409,
      message: 'An answer is already being written.',
      body: { code: 'conflict' },
    });
  });

  it('refreshes a refused session once and tries again', async () => {
    const calls = answerWith(
      () => refusal(401, 'unauthorized', 'Sign in to continue.'),
      eventStream,
    );

    await regenerateAnswer(CONVERSATION, ANSWER, new AbortController().signal);

    expect(calls.map((call) => header(call, 'authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ]);
  });

  it('times only the wait for the stream to open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const calls = answerWith(neverAnswers, eventStream);

    const waiting = regenerateAnswer(CONVERSATION, ANSWER, new AbortController().signal).catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await waiting).toMatchObject({ name: 'TimeoutError' });

    // Once open, the stream may run for minutes.
    await regenerateAnswer(CONVERSATION, ANSWER, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls[1]?.init.signal?.aborted).toBe(false);
  });

  it("stops when the caller's signal aborts", async () => {
    answerWith(neverAnswers);
    const controller = new AbortController();

    const waiting = sendMessage(CONVERSATION, { content: 'Hi', parentId: null }, controller.signal);
    controller.abort(new DOMException('Left the page', 'AbortError'));

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('stopAnswer, saveActiveLeaf and ratings', () => {
  it('stops the answer being written', async () => {
    const calls = answerWith(
      () => json({ stopped: true }),
      () => json({ stopped: false }),
    );

    await expect(stopAnswer(CONVERSATION)).resolves.toBe(true);
    await expect(stopAnswer(CONVERSATION)).resolves.toBe(false);
    expect(calls[0]?.url).toBe(`${base}/stop`);
    expect(calls[0]?.init.method).toBe('POST');
  });

  it('remembers the branch being shown', async () => {
    const conversation = {
      id: CONVERSATION,
      title: 'Hello',
      pinned: false,
      archived: false,
      projectId: null,
      modelPreference: null,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    };
    const calls = answerWith(() => json(conversation));

    await expect(saveActiveLeaf(CONVERSATION, ANSWER)).resolves.toEqual(conversation);
    expect(calls[0]?.url).toBe(base);
    expect(calls[0]?.init.method).toBe('PATCH');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ activeLeafId: ANSWER });
  });

  it('rates an answer and removes the rating', async () => {
    const calls = answerWith(
      () => json({ rating: 'down', reason: 'incorrect' }),
      () => new Response(null, { status: 204 }),
    );

    await expect(
      rateAnswer(CONVERSATION, ANSWER, { rating: 'down', reason: 'incorrect' }),
    ).resolves.toEqual({ rating: 'down', reason: 'incorrect' });
    await expect(clearRating(CONVERSATION, ANSWER)).resolves.toBeUndefined();

    expect(calls.map((call) => [call.url, call.init.method])).toEqual([
      [`${base}/messages/${ANSWER}/feedback`, 'PUT'],
      [`${base}/messages/${ANSWER}/feedback`, 'DELETE'],
    ]);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      rating: 'down',
      reason: 'incorrect',
    });
  });
});

describe('choosing a model, and the daily count', () => {
  const conversation = {
    id: CONVERSATION,
    title: '',
    pinned: false,
    archived: false,
    projectId: null,
    modelPreference: 'groq:openai/gpt-oss-20b',
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
  };

  it('starts a conversation with the model chosen for it, or the default', async () => {
    const calls = answerWith(
      () => json(conversation, 201),
      () => json({ ...conversation, modelPreference: null }, 201),
    );

    await expect(
      createConversation({ modelPreference: 'groq:openai/gpt-oss-20b' }),
    ).resolves.toEqual(conversation);
    await createConversation();

    expect(calls.map((call) => [call.url, call.init.method])).toEqual([
      ['/api/v1/conversations', 'POST'],
      ['/api/v1/conversations', 'POST'],
    ]);
    expect(calls.map((call) => JSON.parse(call.init.body as string) as unknown)).toEqual([
      { modelPreference: 'groq:openai/gpt-oss-20b' },
      {},
    ]);
  });

  it("changes a conversation's model, or goes back to the default", async () => {
    const calls = answerWith(() => json({ ...conversation, modelPreference: null }));

    await updateConversation(CONVERSATION, { modelPreference: null });

    expect(calls[0]?.url).toBe(base);
    expect(calls[0]?.init.method).toBe('PATCH');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ modelPreference: null });
  });

  it('loads the models with their health, and refuses a list that breaks the contract', async () => {
    const model = {
      id: 'groq:openai/gpt-oss-120b',
      name: 'gpt-oss-120b',
      provider: 'groq',
      providerName: 'Groq',
      contextWindow: 131_072,
      vision: false,
      mayTrain: false,
      status: 'limited',
      availableAt: '2026-12-11T10:05:00.000Z',
      answersLeft: 0,
      blocked: null,
    };
    const calls = answerWith(
      () => json({ models: [model] }),
      () => json({ models: [{ ...model, status: 'sleepy' }] }),
    );

    await expect(fetchModels()).resolves.toEqual({ models: [model] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(fetchModels()).rejects.toThrow(UNREADABLE_REPLY);
    expect(calls[0]?.url).toBe('/api/v1/models');
    expect(header(calls[0], 'authorization')).toBe('Bearer token-1');
  });

  it("loads today's count against the cap", async () => {
    const usage = { messages: 3, cap: 40, fullCap: 40, resetsAt: '2026-12-12T00:00:00.000Z' };
    const calls = answerWith(() => json(usage));

    await expect(fetchUsage()).resolves.toEqual(usage);
    expect(calls[0]?.url).toBe('/api/v1/me/usage');
    expect(calls[0]?.init.method).toBe('GET');
  });
});

describe('searchConversations', () => {
  it('asks for the words, and for no more than a limit when given one', async () => {
    const calls = answerWith(
      () => json({ items: [] }),
      () => json({ items: [] }),
    );

    await expect(searchConversations('tide tables')).resolves.toEqual({ items: [] });
    await searchConversations('tide', { limit: 6 });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/conversations/search?q=tide+tables',
      '/api/v1/conversations/search?q=tide&limit=6',
    ]);
    // The limit goes in the address, not to fetch.
    expect(calls[1]?.init).not.toHaveProperty('limit');
  });
});
