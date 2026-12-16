import { findModel, type ChatRequest, type ModelInfo } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import { workersAiError, workersAiModel, type WorkersAiBinding } from '../src/providers/workers-ai';
import { collect } from './helpers/chat';

const REQUEST: ChatRequest = {
  messages: [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hello' },
  ],
  maxOutputTokens: 300,
};

const sse = (payload: unknown): string =>
  `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
const delta = (content: string): string =>
  sse({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const DONE = sse('[DONE]');

// Harmony's control tokens (see openai-compatible.ts), and the first token of each channel name.
const START = 200_006;
const CHANNEL = 200_005;
const MESSAGE = 200_008;
const END = 200_007;
const RETURN = 200_002;
const CALL = 200_012;
const ASSISTANT = 173_781;
const ANALYSIS = 35_644;
const COMMENTARY = 12_606;
const FINAL = 17_196;

/** Chunks without text, one per token, as vLLM sends harmony's control tokens. */
const ids = (...tokens: number[]): string =>
  tokens.map((token) => sse({ choices: [{ index: 0, delta: {}, token_ids: [token] }] })).join('');
/** The header of a message on `channel`: `<|start|>assistant<|channel|>NAME<|message|>`. */
const header = (channel: number): string =>
  ids(START, ASSISTANT, CHANNEL, channel, ...(channel === COMMENTARY ? [815] : []), MESSAGE);
/** Answer text, with its tokens. */
const said = (content: string, tokens: number[]): string =>
  sse({ choices: [{ index: 0, delta: { content }, token_ids: tokens }] });

const live = (): AbortSignal => new AbortController().signal;

function model(id: string): ModelInfo {
  const entry = findModel(id);
  if (!entry) throw new Error(`${id} is not in the registry`);
  return entry;
}

interface Run {
  readonly model: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
}

/** A stream that hands out one part per read, then ends. */
function stream(parts: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const part = parts[next];
        next += 1;
        if (part === undefined) controller.close();
        else controller.enqueue(encoder.encode(part));
      },
    },
    { highWaterMark: 0 },
  );
}

/** A fake binding that records each run and answers with `respond`. */
function binding(respond: (run: Run) => unknown) {
  const runs: Run[] = [];
  const ai: WorkersAiBinding = {
    run: (name, inputs, options) => {
      const run = { model: name, inputs, signal: options.signal };
      runs.push(run);
      return Promise.resolve().then(() => respond(run));
    },
  };
  return { ai, runs };
}

const untilAborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(new Error('3008: Request was aborted'));
      },
      { once: true },
    );
  });

describe('workersAiModel: streaming', () => {
  it('streams an answer through the binding, one text chunk per read', async () => {
    const { ai, runs } = binding(() =>
      stream([
        delta('Hel') + delta('lo'),
        delta(' there'),
        sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
          sse({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 4 } }) +
          DONE,
      ]),
    );
    const gptOss = workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai);
    expect(gptOss.info).toEqual({
      provider: 'workers-ai',
      model: '@cf/openai/gpt-oss-120b',
      contextTokens: 128_000,
      outputTokens: 4_096,
    });

    const { chunks, error } = await collect(gptOss.stream(REQUEST, live()));
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'text', text: ' there' },
      { type: 'finish', reason: 'stop' },
      { type: 'usage', inputTokens: 20, outputTokens: 4 },
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.model).toBe('@cf/openai/gpt-oss-120b');
    expect(runs[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('asks gpt-oss for brief reasoning and token ids, and sets the limit both ways', async () => {
    const { ai, runs } = binding(() => stream([DONE]));
    await collect(
      workersAiModel(model('workers-ai:@cf/openai/gpt-oss-20b'), ai).stream(REQUEST, live()),
    );
    expect(runs[0]?.inputs).toEqual({
      reasoning_effort: 'low',
      return_token_ids: true,
      model: '@cf/openai/gpt-oss-20b',
      messages: REQUEST.messages,
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 300,
      max_tokens: 300,
    });
  });

  it('switches Gemma 4’s thinking off', async () => {
    const { ai, runs } = binding(() => stream([DONE]));
    const gemma = workersAiModel(model('workers-ai:@cf/google/gemma-4-26b-a4b-it'), ai);
    await collect(gemma.stream(REQUEST, live()));
    expect(runs[0]?.inputs).toMatchObject({ chat_template_kwargs: { enable_thinking: false } });
    expect(runs[0]?.inputs).not.toHaveProperty('reasoning_effort');
    expect(runs[0]?.inputs).not.toHaveProperty('return_token_ids');
  });

  it('never yields the reasoning text', async () => {
    const { ai } = binding(() =>
      stream([
        sse({ choices: [{ index: 0, delta: { reasoning_content: 'Let me think' } }] }),
        delta('Answer.') + DONE,
      ]),
    );
    const { chunks } = await collect(
      workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai).stream(REQUEST, live()),
    );
    expect(chunks).toEqual([{ type: 'text', text: 'Answer.' }]);
  });

  it('keeps gpt-oss’s preambles out of the answer, by their token ids', async () => {
    // As gpt-oss wrote one with tools off (live, 2026-12-14): reasoning, then notes on the
    // commentary channel, which vLLM streams as text, then the answer on the final channel.
    const { ai } = binding(() =>
      stream([
        sse({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] }) +
          header(ANALYSIS) +
          sse({ choices: [{ index: 0, delta: { reasoning_content: 'Need year.' } }] }) +
          ids(END),
        header(COMMENTARY) +
          said('We have limited data.', [1_734, 679]) +
          said(' So answer with 1913 citing [1].', [2_632, 6_052]) +
          ids(END),
        header(FINAL) + said('Canberra', [30_141]),
        said(' became the capital in 1913.', [7_042, 290]) +
          ids(RETURN) +
          sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
          DONE,
      ]),
    );
    const { chunks, error } = await collect(
      workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai).stream(REQUEST, live()),
    );
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      { type: 'text', text: 'Canberra' },
      { type: 'text', text: ' became the capital in 1913.' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('keeps the preamble of a tool call out, and makes the call', async () => {
    const { ai } = binding(() =>
      stream([
        header(COMMENTARY) + said('Let me work that out.', [12_345]) + ids(END),
        // A call names its tool after the channel: `commentary to=functions.calculator`.
        ids(START, ASSISTANT, CHANNEL, COMMENTARY, 815, 316, 28, 44_580, MESSAGE) +
          sse({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      function: { name: 'calculator', arguments: '{"expression":"2+2"}' },
                    },
                  ],
                },
                token_ids: [10_848],
              },
            ],
          }) +
          ids(CALL) +
          sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) +
          DONE,
      ]),
    );
    const { chunks, error } = await collect(
      workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai).stream(REQUEST, live()),
    );
    expect(error).toBeUndefined();
    expect(chunks).toEqual([
      {
        type: 'tool_call',
        call: { id: 'call_1', name: 'calculator', arguments: '{"expression":"2+2"}' },
      },
      { type: 'finish', reason: 'tool_calls' },
    ]);
  });

  it('shows all the text when the chunks bring no token ids, or unreadable ones', async () => {
    const { ai } = binding(() =>
      stream([
        delta('We have notes.') +
          sse({ choices: [{ index: 0, delta: { content: ' Answer.' }, token_ids: 'oops' }] }) +
          DONE,
      ]),
    );
    const { chunks, error } = await collect(
      workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai).stream(REQUEST, live()),
    );
    expect(error).toBeUndefined();
    expect(chunks).toEqual([{ type: 'text', text: 'We have notes. Answer.' }]);
  });

  it('fails as bad_response when the binding returns no stream', async () => {
    const { ai } = binding(() => ({ response: 'not streamed' }));
    const { error } = await collect(
      workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai).stream(REQUEST, live()),
    );
    expect(error).toMatchObject({ code: 'bad_response' });
  });
});

describe('workersAiModel: errors', () => {
  const NOW = Date.UTC(2026, 11, 12, 20, 30, 0); // 20:30 UTC: 3.5 hours before the reset

  it.each([
    ['3036: you have used up your daily free allocation of 10,000 neurons', 'rate_limited'],
    [
      'AiError: 4006: you have used up your daily free allocation of 10,000 neurons',
      'rate_limited',
    ],
    ['InferenceUpstreamError: 3040: Capacity temporarily exceeded', 'unavailable'],
    ['3007: Request timeout', 'timeout'],
    ['3006: Request is too large', 'invalid_request'],
    ['5007: No such model @cf/openai/gpt-oss-120b or task', 'invalid_request'],
    ['5028: This model was deprecated', 'invalid_request'],
    ['5035: This model requires the Workers Paid plan', 'unauthorized'],
    ['3023: Service unavailable for this account', 'unauthorized'],
    ['Network connection lost.', 'unavailable'],
  ])('maps %o to %s', async (message, code) => {
    const { ai } = binding(() => Promise.reject(new Error(message)));
    const gptOss = workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai, {
      now: () => NOW,
    });
    const { chunks, error } = await collect(gptOss.stream(REQUEST, live()));
    expect(chunks).toEqual([]);
    expect(error?.code).toBe(code);
    // The message is ours: provider wording never travels further.
    expect(error?.message).not.toContain(message);
  });

  it('waits for the daily reset at midnight UTC when the free neurons are used up', () => {
    const error = workersAiError(
      new Error('3036: daily free allocation used up'),
      Date.UTC(2026, 11, 12, 20, 30),
    );
    expect(error).toMatchObject({ code: 'rate_limited', providerCode: '3036' });
    expect(error.retryAfterMs).toBe(3.5 * 60 * 60 * 1000);
  });

  it('waits for midnight UTC on the code the binding really sends, 4006 (Phase 10)', () => {
    const error = workersAiError(
      new Error(
        '4006: you have used up your daily free allocation of 10,000 neurons, please upgrade to ' +
          "Cloudflare's Workers Paid plan if you would like to continue usage.",
      ),
      Date.UTC(2026, 11, 15, 1, 20),
    );
    expect(error).toMatchObject({ code: 'rate_limited', providerCode: '4006' });
    expect(error.retryAfterMs).toBe((22 * 60 + 40) * 60 * 1000);
  });

  it('keeps the error code for the logs, and nothing when there is none', () => {
    expect(workersAiError(new Error('3040: busy'), 0).providerCode).toBe('3040');
    expect(workersAiError('socket closed', 0)).toMatchObject({
      code: 'unavailable',
      providerCode: undefined,
    });
  });
});

describe('workersAiModel: time limits and cancelling', () => {
  it('cancels a run that has not answered yet, and aborts it', async () => {
    const { ai, runs } = binding((run) => untilAborted(run.signal));
    const caller = new AbortController();
    const gptOss = workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai);
    const pending = collect(gptOss.stream(REQUEST, caller.signal));
    await Promise.resolve();
    await Promise.resolve();
    caller.abort();
    const { error } = await pending;
    expect(error?.code).toBe('cancelled');
    expect(runs[0]?.signal.aborted).toBe(true);
  });

  it('times out when Workers AI does not answer', async () => {
    const { ai, runs } = binding((run) => untilAborted(run.signal));
    const gptOss = workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai, {
      connectTimeoutMs: 20,
    });
    const { error } = await collect(gptOss.stream(REQUEST, live()));
    expect(error?.code).toBe('timeout');
    expect(runs[0]?.signal.aborted).toBe(true);
  });

  it('times out when the stream goes quiet', async () => {
    const { ai } = binding(
      () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(delta('Hi')));
          },
        }),
    );
    const gptOss = workersAiModel(model('workers-ai:@cf/openai/gpt-oss-120b'), ai, {
      idleTimeoutMs: 20,
    });
    const { chunks, error } = await collect(gptOss.stream(REQUEST, live()));
    expect(chunks).toEqual([{ type: 'text', text: 'Hi' }]);
    expect(error?.code).toBe('timeout');
  });
});
