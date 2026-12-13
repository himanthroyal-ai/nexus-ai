import type { ChatChunk, ChatMessage, ChatRequest } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import {
  openAiCompatibleModel,
  type OpenAiCompatibleSettings,
} from '../src/providers/openai-compatible';
import { collect } from './helpers/chat';

const REQUEST: ChatRequest = {
  messages: [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hello' },
  ],
  maxOutputTokens: 256,
};

const sse = (payload: unknown): string =>
  `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
const delta = (content: string): string =>
  sse({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const finish = (reason = 'stop'): string =>
  sse({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const usage = (input: number, output: number): string =>
  sse({
    choices: [],
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
  });
const DONE = sse('[DONE]');

interface SentRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: unknown;
  readonly signal: AbortSignal;
}

type Responder = (signal: AbortSignal) => Response | Promise<Response>;

const untilAborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });

/** A model whose fetch records each request and answers with `respond`. */
function modelWith(respond: Responder, settings: Partial<OpenAiCompatibleSettings> = {}) {
  const sent: SentRequest[] = [];
  const model = openAiCompatibleModel({
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    baseUrl: 'https://api.provider.test/v1',
    apiKey: 'test-key',
    contextTokens: 8_000,
    outputTokens: 1_024,
    ...settings,
    fetch: async (input, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error('the adapter must pass a signal');
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        headers: new Headers(init.headers),
        body,
        signal,
      });
      if (signal.aborted) throw new Error('aborted before the request');
      return respond(signal);
    },
  });
  return { model, sent };
}

/**
 * A streamed answer that hands out one part per network read. After the last part the body
 * ends, or with `hang` stays open. Aborting the request errors it, as a real fetch does, unless
 * it is `deaf`.
 */
function streamed(parts: readonly string[], { hang = false, deaf = false } = {}): Responder {
  return (signal) => {
    const encoder = new TextEncoder();
    let next = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          if (deaf) return;
          signal.addEventListener(
            'abort',
            () => {
              controller.error(new Error('The request was aborted'));
            },
            { once: true },
          );
        },
        async pull(controller) {
          const part = parts[next];
          next += 1;
          if (part !== undefined) controller.enqueue(encoder.encode(part));
          else if (hang) await (deaf ? new Promise<void>(() => undefined) : untilAborted(signal));
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
}

const answer =
  (status: number, body: string | null, headers: Record<string, string> = {}): Responder =>
  () =>
    new Response(body, { status, headers });

const live = (): AbortSignal => new AbortController().signal;

describe('openAiCompatibleModel: streaming', () => {
  it('yields one text chunk per network read, then the finish reason and usage', async () => {
    const { model } = modelWith(
      streamed([delta('Hel') + delta('lo'), delta(' there'), finish() + usage(12, 3) + DONE]),
    );
    expect(model.info).toEqual({
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      contextTokens: 8_000,
      outputTokens: 1_024,
    });

    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'text', text: ' there' },
      { type: 'finish', reason: 'stop' },
      { type: 'usage', inputTokens: 12, outputTokens: 3 },
    ]);
  });

  it('sends a streaming request with only role and content, and our fields win', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]), {
      extraBody: { include_reasoning: false, reasoning_effort: 'medium', stream: false },
    });
    const messages: ChatMessage[] = [
      { role: 'user', content: 'Hello', name: 'someone' } as ChatMessage,
    ];
    await collect(model.stream({ messages, maxOutputTokens: 100, temperature: 0.5 }, live()));

    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe('https://api.provider.test/v1/chat/completions');
    expect(request?.headers.get('authorization')).toBe('Bearer test-key');
    expect(request?.headers.get('content-type')).toBe('application/json');
    expect(request?.body).toEqual({
      include_reasoning: false,
      reasoning_effort: 'medium',
      model: 'openai/gpt-oss-120b',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 100,
      temperature: 0.5,
    });
  });

  it('puts the answer limit in max_tokens when told to', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]), {
      maxTokensFields: ['max_tokens'],
    });
    await collect(model.stream({ ...REQUEST, maxOutputTokens: 100 }, live()));
    expect(sent[0]?.body).toMatchObject({ max_tokens: 100 });
    expect(sent[0]?.body).not.toHaveProperty('max_completion_tokens');
  });

  it('puts the answer limit in both fields when told to', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]), {
      maxTokensFields: ['max_completion_tokens', 'max_tokens'],
    });
    await collect(model.stream({ ...REQUEST, maxOutputTokens: 100 }, live()));
    expect(sent[0]?.body).toMatchObject({ max_completion_tokens: 100, max_tokens: 100 });
  });

  it("reads Workers AI's older chunk shape, with the text in `response`", async () => {
    const { model } = modelWith(
      streamed([
        sse({ response: 'Hel' }) + sse({ response: 'lo' }),
        sse({ response: '', usage: { prompt_tokens: 9, completion_tokens: 2 } }) + DONE,
      ]),
    );
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'usage', inputTokens: 9, outputTokens: 2 },
    ]);
  });

  it('leaves temperature out unless the caller sets it', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]));
    await collect(model.stream(REQUEST, live()));
    expect(sent[0]?.body).not.toHaveProperty('temperature');
  });

  it('reads usage from x_groq and never yields reasoning text', async () => {
    const { model } = modelWith(
      streamed([
        sse({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }], x_groq: {} }),
        sse({ choices: [{ index: 0, delta: { reasoning: 'hidden thoughts' } }] }),
        delta('Answer'),
        sse({
          choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
          x_groq: { id: 'req_1', usage: { prompt_tokens: 5, completion_tokens: 7 } },
        }),
        DONE,
      ]),
    );
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Answer' },
      { type: 'finish', reason: 'length' },
      { type: 'usage', inputTokens: 5, outputTokens: 7 },
    ]);
  });

  it('reassembles an event split across reads, with CRLF line endings', async () => {
    const event = delta('Split across reads').replaceAll('\n', '\r\n');
    const { model } = modelWith(
      streamed([event.slice(0, 9), event.slice(9, 30), event.slice(30), finish() + DONE]),
    );
    const { chunks } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([
      { type: 'text', text: 'Split across reads' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it.each([
    ['stop', 'stop'],
    ['length', 'length'],
    ['content_filter', 'content_filter'],
    ['tool_calls', 'tool_calls'],
    ['function_call', 'other'],
  ])('maps the finish reason %s to %s', async (sent, expected) => {
    const { model } = modelWith(streamed([finish(sent) + DONE]));
    const { chunks } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([{ type: 'finish', reason: expected }]);
  });

  it('accepts a stream that ends after a finish reason without [DONE]', async () => {
    const { model } = modelWith(streamed([delta('Hi'), finish()]));
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Hi' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('stops reading at [DONE] and releases the request', async () => {
    const { model, sent } = modelWith(
      streamed([delta('A') + DONE + delta('ignored'), delta('also ignored')], { hang: true }),
    );
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([{ type: 'text', text: 'A' }]);
    expect(sent[0]?.signal.aborted).toBe(true);
  });

  it('drops a malformed usage instead of failing the answer', async () => {
    const { model } = modelWith(
      streamed([
        delta('A'),
        sse({ choices: [], usage: { prompt_tokens: 'many' } }),
        sse({ choices: [], x_groq: 'unexpected' }),
        finish() + DONE,
      ]),
    );
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'A' },
      { type: 'finish', reason: 'stop' },
    ]);
  });
});

/** A piece of a tool call, as OpenAI streams it. */
const callPiece = (
  index: number | undefined,
  piece: { id?: string; name?: string; args?: string },
): string =>
  sse({
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              ...(index === undefined ? {} : { index }),
              ...(piece.id ? { id: piece.id, type: 'function' } : {}),
              function: {
                ...(piece.name ? { name: piece.name } : {}),
                ...(piece.args === undefined ? {} : { arguments: piece.args }),
              },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });

const CALCULATOR = {
  name: 'calculator',
  description: 'Works out an arithmetic expression exactly.',
  parameters: {
    type: 'object',
    properties: { expression: { type: 'string' } },
    required: ['expression'],
  },
} as const;

describe('openAiCompatibleModel: tool calls', () => {
  it('offers tools in OpenAI’s shape, and sends calls and their results back', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]));
    const messages: ChatMessage[] = [
      { role: 'user', content: 'What is 6 × 7?' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_a', name: 'calculator', arguments: '{"expression":"6*7"}' }],
      },
      { role: 'tool', toolCallId: 'call_a', content: '42' },
      { role: 'assistant', content: 'Checking.', toolCalls: [] },
    ];
    await collect(
      model.stream(
        { messages, maxOutputTokens: 100, tools: [CALCULATOR], toolChoice: 'required' },
        live(),
      ),
    );

    expect(sent[0]?.body).toMatchObject({
      messages: [
        { role: 'user', content: 'What is 6 × 7?' },
        {
          role: 'assistant',
          // Not null, though the format allows it: Workers AI's gpt-oss refuses null.
          content: '',
          tool_calls: [
            {
              id: 'call_a',
              type: 'function',
              function: { name: 'calculator', arguments: '{"expression":"6*7"}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'call_a', content: '42' },
        { role: 'assistant', content: 'Checking.' },
      ],
      tools: [{ type: 'function', function: CALCULATOR }],
      tool_choice: 'required',
    });
  });

  it('names a tool the model must call, and sends no tools when none may be called', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]));
    await collect(
      model.stream({ ...REQUEST, tools: [CALCULATOR], toolChoice: { name: 'calculator' } }, live()),
    );
    await collect(model.stream({ ...REQUEST, tools: [], toolChoice: 'required' }, live()));
    await collect(model.stream({ ...REQUEST, tools: [CALCULATOR] }, live()));
    // Providers don't all keep to tool_choice none, so the tools are left out instead.
    await collect(model.stream({ ...REQUEST, tools: [CALCULATOR], toolChoice: 'none' }, live()));

    expect(sent[0]?.body).toMatchObject({
      tool_choice: { type: 'function', function: { name: 'calculator' } },
    });
    expect(sent[1]?.body).not.toHaveProperty('tools');
    expect(sent[1]?.body).not.toHaveProperty('tool_choice');
    expect(sent[2]?.body).toHaveProperty('tools');
    expect(sent[2]?.body).not.toHaveProperty('tool_choice');
    expect(sent[3]?.body).not.toHaveProperty('tools');
    expect(sent[3]?.body).not.toHaveProperty('tool_choice');
  });

  it('gathers each call from its pieces, across reads, and yields it whole before finish', async () => {
    const { model } = modelWith(
      streamed([
        delta('Let me work these out.') + callPiece(0, { id: 'call_a', name: 'calculator' }),
        callPiece(0, { args: '{"expre' }) + callPiece(1, { id: 'call_b', name: 'calculator' }),
        callPiece(1, { args: '{"expression":"2^10"}' }) + callPiece(0, { args: 'ssion":"6*7"}' }),
        finish('tool_calls') + usage(40, 25) + DONE,
      ]),
    );
    const { chunks, error } = await collect(
      model.stream({ ...REQUEST, tools: [CALCULATOR] }, live()),
    );
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Let me work these out.' },
      {
        type: 'tool_call',
        call: { id: 'call_a', name: 'calculator', arguments: '{"expression":"6*7"}' },
      },
      {
        type: 'tool_call',
        call: { id: 'call_b', name: 'calculator', arguments: '{"expression":"2^10"}' },
      },
      { type: 'finish', reason: 'tool_calls' },
      { type: 'usage', inputTokens: 40, outputTokens: 25 },
    ]);
  });

  it('says tool_calls for a provider that says stop, and keeps length for a call cut short', async () => {
    const said = modelWith(
      streamed([callPiece(0, { id: 'call_a', name: 'calculator', args: '{}' }), finish('stop')]),
    );
    expect((await collect(said.model.stream(REQUEST, live()))).chunks.at(-1)).toEqual({
      type: 'finish',
      reason: 'tool_calls',
    });

    const cut = modelWith(
      streamed([
        callPiece(0, { id: 'call_a', name: 'calculator', args: '{"expr' }),
        finish('length'),
      ]),
    );
    expect((await collect(cut.model.stream(REQUEST, live()))).chunks).toEqual([
      { type: 'tool_call', call: { id: 'call_a', name: 'calculator', arguments: '{"expr' } },
      { type: 'finish', reason: 'length' },
    ]);
  });

  it('reads calls without an index, whole or in pieces, as some providers send them', async () => {
    const { model } = modelWith(
      streamed([
        callPiece(undefined, { id: 'one', name: 'calculator', args: '{"expression":"1+1"}' }),
        callPiece(undefined, { id: 'two', name: 'calculator', args: '{"expression":' }),
        callPiece(undefined, { args: '"2+2"}' }),
        callPiece(undefined, { name: 'datetime' }),
        finish('tool_calls') + DONE,
      ]),
    );
    const { chunks } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([
      {
        type: 'tool_call',
        call: { id: 'one', name: 'calculator', arguments: '{"expression":"1+1"}' },
      },
      {
        type: 'tool_call',
        call: { id: 'two', name: 'calculator', arguments: '{"expression":"2+2"}' },
      },
      // No id: named by its place, and no arguments make an empty object.
      { type: 'tool_call', call: { id: 'call_2', name: 'datetime', arguments: '{}' } },
      { type: 'finish', reason: 'tool_calls' },
    ]);
  });

  it('reads whole calls in Workers AI’s older shape, and calls with no finish reason', async () => {
    const { model } = modelWith(
      streamed([
        sse({
          response: null,
          tool_calls: [
            { name: 'calculator', arguments: { expression: '3*3' } },
            { name: 'datetime', arguments: '{"zone":"Asia/Kolkata"}' },
          ],
        }),
        DONE,
      ]),
    );
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      {
        type: 'tool_call',
        call: { id: 'call_0', name: 'calculator', arguments: '{"expression":"3*3"}' },
      },
      {
        type: 'tool_call',
        call: { id: 'call_1', name: 'datetime', arguments: '{"zone":"Asia/Kolkata"}' },
      },
      { type: 'finish', reason: 'tool_calls' },
    ]);
  });
});

describe('openAiCompatibleModel: provider errors', () => {
  const body = (type: string, code: string | number | null, message = 'Provider says no') =>
    JSON.stringify({ error: { message, type, code } });

  const cases: [
    status: number,
    responseBody: string,
    code: string,
    providerCode: string | undefined,
  ][] = [
    [401, body('invalid_request_error', 'invalid_api_key'), 'unauthorized', 'invalid_api_key'],
    [403, body('permission_error', null), 'unauthorized', 'permission_error'],
    [400, body('invalid_request_error', null), 'invalid_request', 'invalid_request_error'],
    [404, body('invalid_request_error', 'model_not_found'), 'invalid_request', 'model_not_found'],
    [413, body('tokens', 'rate_limit_exceeded'), 'invalid_request', 'rate_limit_exceeded'],
    [422, body('invalid_request_error', null), 'invalid_request', 'invalid_request_error'],
    [408, 'Request Timeout', 'unavailable', undefined],
    [500, 'Internal Server Error', 'unavailable', undefined],
    // A word names the error better than a number.
    [503, body('service_unavailable', 503), 'unavailable', 'service_unavailable'],
  ];

  for (const [status, responseBody, code, providerCode] of cases) {
    it(`maps HTTP ${String(status)} to ${code}`, async () => {
      const { model } = modelWith(answer(status, responseBody));
      const { chunks, error } = await collect(model.stream(REQUEST, live()));
      expect(chunks).toEqual([]);
      expect(error).toMatchObject({ code, status, providerCode });
      // The message is ours: provider wording never travels further.
      expect(error?.message).not.toContain('Provider says no');
    });
  }

  describe("Google's error bodies", () => {
    const google = (code: number, status: string, details: unknown[] = []) =>
      JSON.stringify([{ error: { code, message: 'Provider says no', status, details } }]);
    const retryInfo = (delay: string) => ({
      '@type': 'type.googleapis.com/google.rpc.RetryInfo',
      retryDelay: delay,
    });
    const quotaFailure = {
      '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
      violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }],
    };

    it('reads the wait from RetryInfo, and the status as the code', async () => {
      const { model } = modelWith(
        answer(429, google(429, 'RESOURCE_EXHAUSTED', [quotaFailure, retryInfo('13.2s')])),
      );
      const { error } = await collect(model.stream(REQUEST, live()));
      expect(error).toMatchObject({
        code: 'rate_limited',
        status: 429,
        providerCode: 'RESOURCE_EXHAUSTED',
        retryAfterMs: 13_200,
      });
    });

    it('prefers a retry-after header to RetryInfo', async () => {
      const { model } = modelWith(
        answer(429, google(429, 'RESOURCE_EXHAUSTED', [retryInfo('60s')]), { 'retry-after': '2' }),
      );
      const { error } = await collect(model.stream(REQUEST, live()));
      expect(error?.retryAfterMs).toBe(2_000);
    });

    it.each([
      [400, 'INVALID_ARGUMENT', 'invalid_request'],
      [403, 'PERMISSION_DENIED', 'unauthorized'],
      [503, 'UNAVAILABLE', 'unavailable'],
    ])('maps %i %s to %s', async (status, googleStatus, code) => {
      const { model } = modelWith(answer(status, google(status, googleStatus)));
      const { error } = await collect(model.stream(REQUEST, live()));
      expect(error).toMatchObject({ code, status, providerCode: googleStatus });
    });

    it('ignores a RetryInfo it cannot read', async () => {
      const { model } = modelWith(
        answer(429, google(429, 'RESOURCE_EXHAUSTED', [retryInfo('soon')])),
      );
      const { error } = await collect(model.stream(REQUEST, live()));
      expect(error).toMatchObject({ code: 'rate_limited', retryAfterMs: undefined });
    });
  });

  it('maps 429 to rate_limited with the wait the provider asked for', async () => {
    const { model } = modelWith(
      answer(429, body('tokens', 'rate_limit_exceeded'), { 'retry-after': '7.5' }),
    );
    const { error } = await collect(model.stream(REQUEST, live()));
    expect(error).toMatchObject({
      code: 'rate_limited',
      retryable: true,
      status: 429,
      retryAfterMs: 7500,
      providerCode: 'rate_limit_exceeded',
    });
  });

  it.each([[{}], [{ 'retry-after': 'soon' }], [{ 'retry-after': '0' }]])(
    'leaves retryAfterMs unset for a retry-after it cannot use (%o)',
    async (headers) => {
      const { model } = modelWith(answer(429, '', headers));
      const { error } = await collect(model.stream(REQUEST, live()));
      expect(error?.code).toBe('rate_limited');
      expect(error?.retryAfterMs).toBeUndefined();
    },
  );

  it('treats an error sent mid-stream as unavailable, after the text so far', async () => {
    const { model } = modelWith(
      streamed([delta('Hal'), sse({ error: { message: 'boom', type: 'internal_server_error' } })]),
    );
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([{ type: 'text', text: 'Hal' }]);
    expect(error).toMatchObject({
      code: 'unavailable',
      retryable: true,
      providerCode: 'internal_server_error',
    });
  });

  it('fails as unavailable when the stream ends before the answer does', async () => {
    const { model } = modelWith(streamed([delta('Hi')]));
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([{ type: 'text', text: 'Hi' }]);
    expect(error).toMatchObject({ code: 'unavailable', retryable: true });
  });

  it.each([
    ['a chunk that is not JSON', sse('not json')],
    ['a chunk of an unknown shape', sse({ choices: 'nope' })],
  ])('fails as bad_response on %s', async (_label, part) => {
    const { model } = modelWith(streamed([part]));
    const { error } = await collect(model.stream(REQUEST, live()));
    expect(error).toMatchObject({ code: 'bad_response', retryable: true });
  });

  it('fails as bad_response when the answer has no body', async () => {
    const { model } = modelWith(answer(200, null));
    const { error } = await collect(model.stream(REQUEST, live()));
    expect(error?.code).toBe('bad_response');
  });

  it('fails as unavailable when the connection fails', async () => {
    const { model } = modelWith(() => {
      throw new TypeError('Network connection lost.');
    });
    const { error } = await collect(model.stream(REQUEST, live()));
    expect(error).toMatchObject({ code: 'unavailable', retryable: true });
    expect(error?.cause).toBeInstanceOf(TypeError);
  });
});

describe('openAiCompatibleModel: time limits and cancelling', () => {
  const neverAnswers: Responder = async (signal) => {
    await untilAborted(signal);
    throw new Error('The request was aborted');
  };

  it('times out when the provider does not answer', async () => {
    const { model, sent } = modelWith(neverAnswers, { connectTimeoutMs: 20 });
    const { error } = await collect(model.stream(REQUEST, live()));
    expect(error).toMatchObject({ code: 'timeout', retryable: true });
    expect(sent[0]?.signal.aborted).toBe(true);
  });

  it('times out when the stream goes quiet', async () => {
    const { model } = modelWith(streamed([delta('Hi')], { hang: true }), { idleTimeoutMs: 20 });
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([{ type: 'text', text: 'Hi' }]);
    expect(error?.code).toBe('timeout');
  });

  it('does not count the consumer’s own time against the idle limit', async () => {
    const { model } = modelWith(streamed([delta('A'), delta('B'), finish() + DONE]), {
      idleTimeoutMs: 30,
    });
    const chunks: ChatChunk[] = [];
    for await (const chunk of model.stream(REQUEST, live())) {
      chunks.push(chunk);
      await new Promise((resolve) => setTimeout(resolve, 90));
    }
    expect(chunks).toEqual([
      { type: 'text', text: 'A' },
      { type: 'text', text: 'B' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('cancels without calling the provider when already aborted', async () => {
    const { model, sent } = modelWith(streamed([finish() + DONE]));
    const caller = new AbortController();
    caller.abort();
    const { error } = await collect(model.stream(REQUEST, caller.signal));
    expect(error).toMatchObject({ code: 'cancelled', retryable: false });
    expect(sent).toHaveLength(0);
  });

  it('cancels while waiting for the provider, rather than timing out', async () => {
    const { model, sent } = modelWith(neverAnswers);
    const caller = new AbortController();
    const result = collect(model.stream(REQUEST, caller.signal));
    await new Promise((resolve) => setTimeout(resolve, 10));
    caller.abort();
    expect((await result).error?.code).toBe('cancelled');
    expect(sent[0]?.signal.aborted).toBe(true);
  });

  it('cancels mid-stream and releases the upstream request', async () => {
    const { model, sent } = modelWith(streamed([delta('A')], { hang: true }));
    const caller = new AbortController();
    const stream = model.stream(REQUEST, caller.signal)[Symbol.asyncIterator]();
    expect(await stream.next()).toEqual({ done: false, value: { type: 'text', text: 'A' } });
    const waiting = stream.next();
    caller.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'cancelled' });
    expect(sent[0]?.signal.aborted).toBe(true);
  });

  it('ends the stream itself when the body ignores the abort', async () => {
    const { model } = modelWith(streamed([delta('A')], { hang: true, deaf: true }));
    const caller = new AbortController();
    const stream = model.stream(REQUEST, caller.signal)[Symbol.asyncIterator]();
    await stream.next();
    const waiting = stream.next();
    caller.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('times out a body that ignores the abort', async () => {
    const { model } = modelWith(streamed([delta('Hi')], { hang: true, deaf: true }), {
      idleTimeoutMs: 20,
    });
    const { chunks, error } = await collect(model.stream(REQUEST, live()));
    expect(chunks).toEqual([{ type: 'text', text: 'Hi' }]);
    expect(error?.code).toBe('timeout');
  });

  it('releases the upstream request when the consumer stops early', async () => {
    const { model, sent } = modelWith(streamed([delta('A'), delta('B')], { hang: true }));
    const stream = model.stream(REQUEST, live())[Symbol.asyncIterator]();
    await stream.next();
    await stream.return?.();
    expect(sent[0]?.signal.aborted).toBe(true);
  });
});
