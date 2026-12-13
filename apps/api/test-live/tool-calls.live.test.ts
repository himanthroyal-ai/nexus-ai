import {
  MODELS,
  withJsonToolCalls,
  type ChatChunk,
  type ChatMessage,
  type ChatModel,
  type ChatRequest,
  type ModelInfo,
  type ToolSpec,
} from '@nexus/core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { chatModelFor, configuredProviders } from '../src/providers';
import { collect, textOf } from '../test/helpers/chat';

/**
 * Tool calls for real (Phase 7), through the adapters the app uses. Each configured model is
 * offered a calculator and must call it for a sum it can't be trusted with, take the result back
 * and answer from it, leave it alone when nothing needs it, and answer in words when calls are
 * ruled out or no tools are on offer. The JSON fallback (withJsonToolCalls) is checked on the
 * first model of each provider, as a model without tool calls of its own would use it. A
 * provider that isn't set up is skipped.
 */
const configured = configuredProviders(env);

const CALCULATOR: ToolSpec = {
  name: 'calculator',
  description: 'Works out an arithmetic expression exactly, such as "12 * (3 + 4)".',
  parameters: {
    type: 'object',
    properties: { expression: { type: 'string', description: 'The expression to work out.' } },
    required: ['expression'],
    additionalProperties: false,
  },
};

const SYSTEM =
  'You are a helpful assistant. Use a tool only when the question needs it. Answer briefly.';
const SUM = 'What is 48271 * 39119? Work it out with the calculator.';
const TOOLS_OFF = 'You cannot call tools for this answer: answer in words from what you know.';
const PRODUCT = String(48271 * 39119);

type Finish = Extract<ChatChunk, { type: 'finish' }>;

/** One call: its tool calls, text and finish reason, how long it took, and what it printed. */
async function run(label: string, model: ChatModel, request: Omit<ChatRequest, 'maxOutputTokens'>) {
  const started = Date.now();
  const { chunks, error } = await collect(
    model.stream({ maxOutputTokens: 1_024, ...request }, AbortSignal.timeout(90_000)),
  );
  const result = {
    calls: chunks.flatMap((chunk) => (chunk.type === 'tool_call' ? [chunk.call] : [])),
    text: textOf(chunks),
    finish: chunks.findLast((chunk): chunk is Finish => chunk.type === 'finish')?.reason,
    error,
  };
  const calls = result.calls.map((call) => `${call.name}(${call.arguments})`).join(', ');
  console.log(
    `${label}: ${error ? `failed (${error.code}: ${error.message.slice(0, 200)})` : `finish ${String(result.finish)}`};` +
      ` ${calls || 'no calls'}; "${result.text.replace(/\s+/g, ' ').trim().slice(0, 100)}"` +
      ` in ${String(Date.now() - started)} ms`,
  );
  return result;
}

/** Asks for the sum, checks the calls, sends back the result, and checks the answer. */
async function callAndAnswer(label: string, model: ChatModel): Promise<void> {
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: SUM },
  ];
  const first = await run(`${label} call`, model, { messages, tools: [CALCULATOR] });
  expect(first.error).toBeUndefined();
  expect(first.calls.length).toBeGreaterThan(0);
  expect(first.finish).toBe('tool_calls');
  for (const call of first.calls) {
    expect(call.name).toBe('calculator');
    expect(call.id).not.toBe('');
    const args = JSON.parse(call.arguments) as { readonly expression?: unknown };
    expect(typeof args.expression).toBe('string');
  }

  // The results go back as the agent will send them: the call, then one result for each.
  const second = await run(`${label} answer`, model, {
    messages: [
      ...messages,
      { role: 'assistant', content: first.text, toolCalls: first.calls },
      ...first.calls.map((call): ChatMessage => ({
        role: 'tool',
        toolCallId: call.id,
        content: PRODUCT,
      })),
    ],
    tools: [CALCULATOR],
  });
  expect(second.error).toBeUndefined();
  expect(second.calls).toEqual([]);
  expect(second.finish).toBe('stop');
  expect(second.text.replace(/[^0-9]/g, '')).toContain(PRODUCT);
}

/** A question that needs no tool, with the calculator on offer: one call, and no tool call. */
async function noToolNeeded(label: string, model: ChatModel): Promise<void> {
  const result = await run(label, model, {
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: 'Reply with exactly one word: pong' },
    ],
    tools: [CALCULATOR],
  });
  expect(result.error).toBeUndefined();
  expect(result.calls).toEqual([]);
  expect(result.finish).toBe('stop');
  expect(result.text.toLowerCase()).toContain('pong');
}

function build(entry: ModelInfo): ChatModel {
  const model = chatModelFor(entry, env);
  if (!model) throw new Error(`${entry.id} could not be built`);
  return model;
}

describe.each(MODELS.map((entry) => [entry.id, entry] as const))('%s', (id, entry) => {
  const check = it.skipIf(!configured.has(entry.provider));

  check('calls the calculator for a sum, and answers from its result', async () => {
    await callAndAnswer(id, build(entry));
  });

  check('leaves the calculator alone when nothing needs it', async () => {
    await noToolNeeded(`${id} no tool`, build(entry));
  });

  check('answers in words when tool calls are ruled out', async () => {
    // As the agent will ask once it has run out of steps: the prompt says the tools are off,
    // since asked to use one that isn't offered, gpt-oss calls it anyway (and Groq fails it).
    const result = await run(`${id} none`, build(entry), {
      messages: [
        { role: 'system', content: `${SYSTEM} ${TOOLS_OFF}` },
        { role: 'user', content: SUM },
      ],
      tools: [CALCULATOR],
      toolChoice: 'none',
    });
    expect(result.error).toBeUndefined();
    expect(result.calls).toEqual([]);
    expect(result.finish).toBe('stop');
    expect(result.text.trim()).not.toBe('');
    // Told not to call with the tools still on offer, Gemma wrote a call out as text instead.
    expect(result.text).not.toMatch(/tool_call/i);
  });

  check('answers from earlier results with no tools on offer', async () => {
    const call = {
      id: 'call_1',
      name: 'calculator',
      arguments: JSON.stringify({ expression: '48271 * 39119' }),
    };
    const result = await run(`${id} no tools`, build(entry), {
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: SUM },
        { role: 'assistant', content: '', toolCalls: [call] },
        { role: 'tool', toolCallId: call.id, content: PRODUCT },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.calls).toEqual([]);
    expect(result.text.replace(/[^0-9]/g, '')).toContain(PRODUCT);
  });
});

/** One model per configured provider: the first the registry lists. */
const firstOfEachProvider = MODELS.filter(
  (entry, index) => MODELS.findIndex((other) => other.provider === entry.provider) === index,
);

describe.each(firstOfEachProvider.map((entry) => [entry.id, entry] as const))(
  '%s through JSON',
  (id, entry) => {
    const check = it.skipIf(!configured.has(entry.provider));

    check('calls the calculator for a sum, and answers from its result', async () => {
      await callAndAnswer(`${id} json`, withJsonToolCalls(build(entry)));
    });

    check('leaves the calculator alone when nothing needs it', async () => {
      await noToolNeeded(`${id} json no tool`, withJsonToolCalls(build(entry)));
    });
  },
);
