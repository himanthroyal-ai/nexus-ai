import { describe, expect, it } from 'vitest';
import {
  toolInstructions,
  withJsonToolCalls,
  type ChatChunk,
  type ChatModel,
  type ChatRequest,
  type ToolSpec,
} from '../src';

const CALCULATOR: ToolSpec = {
  name: 'calculator',
  description: 'Works out an arithmetic expression exactly.',
  parameters: {
    type: 'object',
    properties: { expression: { type: 'string' } },
    required: ['expression'],
  },
};

const DATETIME: ToolSpec = {
  name: 'datetime',
  description: 'Tells the date and time.',
  parameters: { type: 'object', properties: {} },
};

/** A model without tools that answers with these chunks and keeps each request it gets. */
function plainModel(chunks: readonly ChatChunk[]): { model: ChatModel; sent: ChatRequest[] } {
  const sent: ChatRequest[] = [];
  const model: ChatModel = {
    info: { provider: 'test', model: 'plain', contextTokens: 8_000, outputTokens: 512 },
    async *stream(request) {
      sent.push(request);
      await Promise.resolve();
      yield* chunks;
    },
  };
  return { model, sent };
}

async function collect(model: ChatModel, request: ChatRequest): Promise<ChatChunk[]> {
  const chunks: ChatChunk[] = [];
  for await (const chunk of model.stream(request, new AbortController().signal)) {
    chunks.push(chunk);
  }
  return chunks;
}

const text = (value: string): ChatChunk => ({ type: 'text', text: value });
const STOP: ChatChunk = { type: 'finish', reason: 'stop' };
const USAGE: ChatChunk = { type: 'usage', inputTokens: 90, outputTokens: 20 };

describe('tool calls written as JSON', () => {
  it('describes the tools in the system prompt, with what to answer to call them', async () => {
    const { model, sent } = plainModel([text('Hello.'), STOP]);
    await collect(withJsonToolCalls(model), {
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
      ],
      maxOutputTokens: 100,
      temperature: 0.2,
      tools: [CALCULATOR],
      toolChoice: 'auto',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('tools');
    expect(sent[0]).not.toHaveProperty('toolChoice');
    expect(sent[0]?.temperature).toBe(0.2);
    const [system, user] = sent[0]?.messages ?? [];
    expect(system?.role).toBe('system');
    expect(system?.content).toMatch(/^Be brief\.\n\nYou can call tools\./);
    expect(system?.content).toContain('{"tool_calls":[{"name":"<tool>"');
    expect(system?.content).toContain(
      `- calculator: Works out an arithmetic expression exactly. ${JSON.stringify(CALCULATOR.parameters)}`,
    );
    expect(user).toEqual({ role: 'user', content: 'Hi' });
  });

  it('asks for a call when one is required, or for the tool named', () => {
    expect(toolInstructions([CALCULATOR], 'required')).toMatch(/\n\nCall a tool now\.$/);
    expect(toolInstructions([CALCULATOR], { name: 'calculator' })).toMatch(
      /\n\nCall the tool calculator now\.$/,
    );
    expect(toolInstructions([CALCULATOR], 'auto')).not.toContain('now.');
  });

  it('streams an answer in plain text as it comes', async () => {
    const { model } = plainModel([text('  '), text('The answer'), text(' is 42.'), USAGE, STOP]);
    const chunks = await collect(withJsonToolCalls(model), {
      messages: [{ role: 'user', content: 'Hi' }],
      maxOutputTokens: 100,
      tools: [CALCULATOR],
    });
    expect(chunks).toEqual([text('  The answer'), text(' is 42.'), USAGE, STOP]);
  });

  it('reads an answer that is a tool_calls object as calls, in a code fence too', async () => {
    const json = '{"tool_calls":[{"name":"calculator","arguments":{"expression":"6*7"}},';
    const { model } = plainModel([
      text('```json\n'),
      text(json),
      text('{"name":"datetime"}]}\n```'),
      USAGE,
      STOP,
    ]);
    const chunks = await collect(withJsonToolCalls(model), {
      messages: [{ role: 'user', content: 'What is 6 × 7, and what time is it?' }],
      maxOutputTokens: 100,
      tools: [CALCULATOR, DATETIME],
    });
    expect(chunks).toEqual([
      USAGE,
      {
        type: 'tool_call',
        call: { id: 'json_call_0', name: 'calculator', arguments: '{"expression":"6*7"}' },
      },
      { type: 'tool_call', call: { id: 'json_call_1', name: 'datetime', arguments: '{}' } },
      { type: 'finish', reason: 'tool_calls' },
    ]);
  });

  it('keeps an answer that only looks like JSON, or names a tool not offered', async () => {
    for (const answer of [
      '{"total": 42}',
      '{"tool_calls":[{"name":"shell","arguments":{"command":"ls"}}]}',
      '{"tool_calls":[]}',
      '{not json',
    ]) {
      const { model } = plainModel([text(answer), STOP]);
      const chunks = await collect(withJsonToolCalls(model), {
        messages: [{ role: 'user', content: 'Hi' }],
        maxOutputTokens: 100,
        tools: [CALCULATOR],
      });
      expect(chunks).toEqual([text(answer), STOP]);
    }
  });

  it('sends earlier calls as their JSON and results as messages, numbering new calls after them', async () => {
    const { model, sent } = plainModel([
      text('{"tool_calls":[{"name":"calculator","arguments":"{\\"expression\\":\\"42+1\\"}"}]}'),
      STOP,
    ]);
    const chunks = await collect(withJsonToolCalls(model), {
      messages: [
        { role: 'user', content: 'What is 6 × 7, plus one?' },
        {
          role: 'assistant',
          content: 'First the product.',
          toolCalls: [{ id: 'call_a', name: 'calculator', arguments: '{"expression":"6*7"}' }],
        },
        { role: 'tool', toolCallId: 'call_a', content: '42' },
      ],
      maxOutputTokens: 100,
      tools: [CALCULATOR],
    });

    expect(sent[0]?.messages.slice(1)).toEqual([
      { role: 'user', content: 'What is 6 × 7, plus one?' },
      {
        role: 'assistant',
        content:
          'First the product.\n{"tool_calls":[{"name":"calculator","arguments":{"expression":"6*7"}}]}',
      },
      { role: 'user', content: 'Result of calculator (call call_a):\n42' },
    ]);
    expect(chunks[0]).toEqual({
      type: 'tool_call',
      call: { id: 'json_call_1', name: 'calculator', arguments: '{"expression":"42+1"}' },
    });
  });

  it('answers in plain text when no tool may be called, with the history still as text', async () => {
    const { model, sent } = plainModel([text('{"tool_calls":[{"name":"calculator"}]}'), STOP]);
    const chunks = await collect(withJsonToolCalls(model), {
      messages: [
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c', name: 'datetime', arguments: '?' }],
        },
        { role: 'tool', toolCallId: 'c', content: 'Monday' },
        { role: 'tool', toolCallId: 'unknown', content: 'Nothing' },
      ],
      maxOutputTokens: 100,
      tools: [CALCULATOR],
      toolChoice: 'none',
    });
    expect(sent[0]?.messages).toEqual([
      { role: 'assistant', content: '{"tool_calls":[{"name":"datetime","arguments":"?"}]}' },
      { role: 'user', content: 'Result of datetime (call c):\nMonday' },
      { role: 'user', content: 'Result of a tool (call unknown):\nNothing' },
    ]);
    // With no tools offered, nothing is read as a call.
    expect(chunks).toEqual([text('{"tool_calls":[{"name":"calculator"}]}'), STOP]);
  });

  it('keeps a finish cut short by the length limit', async () => {
    const { model } = plainModel([
      text('{"tool_calls":[{"name":"calculator","arguments":{}}]}'),
      { type: 'finish', reason: 'length' },
    ]);
    const chunks = await collect(withJsonToolCalls(model), {
      messages: [{ role: 'user', content: 'Hi' }],
      maxOutputTokens: 100,
      tools: [CALCULATOR],
    });
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: 'length' });
  });
});
