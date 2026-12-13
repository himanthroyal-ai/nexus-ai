import type {
  ChatChunk,
  ChatMessage,
  ChatModel,
  ChatRequest,
  ToolCall,
  ToolChoice,
  ToolSpec,
} from './chat-model';

/**
 * Tool calls for a model without them (ARCHITECTURE §5.3): the tools are described in the
 * system prompt, and the model calls them by answering with nothing but a JSON object,
 * `{"tool_calls":[{"name":…,"arguments":{…}}]}`. Earlier calls and results go back as text,
 * since such a model knows no `tool` role.
 *
 * An answer that starts with `{` (or a code fence) is held back and read as calls; any other
 * answer streams as it comes. So the JSON never reaches the reader, but a model that writes a
 * sentence before its JSON is taken at its word: that is its answer.
 */
export function withJsonToolCalls(model: ChatModel): ChatModel {
  return {
    info: model.info,
    async *stream(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatChunk> {
      const tools = request.toolChoice === 'none' ? [] : (request.tools ?? []);
      const plain: ChatRequest = {
        messages: textMessages(request.messages, tools, request.toolChoice),
        maxOutputTokens: request.maxOutputTokens,
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      };
      if (tools.length === 0) {
        yield* model.stream(plain, signal);
        return;
      }

      // Until the first character that isn't a space, it can't be told which it is.
      let held = '';
      let mode: 'deciding' | 'answer' | 'calls' = 'deciding';
      const others: ChatChunk[] = [];
      for await (const chunk of model.stream(plain, signal)) {
        if (chunk.type !== 'text') {
          if (mode === 'answer' || chunk.type === 'usage') yield chunk;
          else others.push(chunk);
          continue;
        }
        if (mode === 'answer') {
          yield chunk;
          continue;
        }
        held += chunk.text;
        if (mode === 'deciding') {
          const start = held.trimStart();
          if (start === '') continue;
          mode = start.startsWith('{') || start.startsWith('`') ? 'calls' : 'answer';
          if (mode === 'answer') {
            yield { type: 'text', text: held };
            yield* others.splice(0);
          }
        }
      }
      if (mode === 'answer') return;

      const calls = readCalls(held, tools, firstCallNumber(request.messages));
      if (calls === undefined) {
        // Not calls after all: what it wrote is its answer.
        if (held !== '') yield { type: 'text', text: held };
        yield* others;
        return;
      }
      for (const call of calls) yield { type: 'tool_call', call };
      // Calls end with a finish that says so, also from a provider that sent no finish at all.
      if (!others.some((chunk) => chunk.type === 'finish')) {
        others.push({ type: 'finish', reason: 'tool_calls' });
      }
      yield* others.map((chunk): ChatChunk =>
        chunk.type === 'finish' && chunk.reason !== 'length'
          ? { type: 'finish', reason: 'tool_calls' }
          : chunk,
      );
    },
  };
}

/** How the tools are described, and how to call them. */
export function toolInstructions(tools: readonly ToolSpec[], choice?: ToolChoice): string {
  const lines = [
    'You can call tools. To call one or more, answer with only this JSON, and nothing before or',
    'after it:',
    '{"tool_calls":[{"name":"<tool>","arguments":{<its arguments>}}]}',
    'Their results come back in the next message. Then call more tools, or answer in plain text.',
    '',
    'Tools (each with a JSON Schema for its arguments):',
    ...tools.map(
      (tool) => `- ${tool.name}: ${tool.description} ${JSON.stringify(tool.parameters)}`,
    ),
  ];
  if (choice === 'required') lines.push('', 'Call a tool now.');
  if (typeof choice === 'object') lines.push('', `Call the tool ${choice.name} now.`);
  return lines.join('\n');
}

/**
 * The conversation as text: the tools' description joins the first system message (or becomes
 * one), each call becomes its JSON, and each result a message saying which call it answers.
 */
function textMessages(
  messages: readonly ChatMessage[],
  tools: readonly ToolSpec[],
  choice: ToolChoice | undefined,
): ChatMessage[] {
  const names = new Map<string, string>();
  const converted = messages.map((message): ChatMessage => {
    if (message.role === 'tool') {
      const name = names.get(message.toolCallId) ?? 'a tool';
      return {
        role: 'user',
        content: `Result of ${name} (call ${message.toolCallId}):\n${message.content}`,
      };
    }
    if (message.role === 'assistant' && message.toolCalls !== undefined) {
      if (message.toolCalls.length === 0) return { role: 'assistant', content: message.content };
      for (const call of message.toolCalls) names.set(call.id, call.name);
      const json = JSON.stringify({
        tool_calls: message.toolCalls.map((call) => ({
          name: call.name,
          arguments: parsedOr(call.arguments),
        })),
      });
      return {
        role: 'assistant',
        content: message.content === '' ? json : `${message.content}\n${json}`,
      };
    }
    return message;
  });
  if (tools.length === 0) return converted;

  const instructions = toolInstructions(tools, choice);
  const first = converted[0];
  if (first?.role === 'system') {
    return [
      { role: 'system', content: `${first.content}\n\n${instructions}` },
      ...converted.slice(1),
    ];
  }
  return [{ role: 'system', content: instructions }, ...converted];
}

/** The arguments as an object when they are JSON, so the model sees them as it would write them. */
function parsedOr(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * The calls in an answer that is a `tool_calls` object, perhaps in a code fence. Undefined when
 * it isn't one, or names a tool that wasn't offered: the agent checks arguments, but a name
 * must at least be real to be a call.
 */
function readCalls(
  text: string,
  tools: readonly ToolSpec[],
  firstNumber: number,
): ToolCall[] | undefined {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*\n?/i, '')
    .replace(/\n?```$/, '')
    .trim();
  let value: unknown;
  try {
    value = JSON.parse(unfenced);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || !('tool_calls' in value)) return undefined;
  if (!Array.isArray(value.tool_calls)) return undefined;
  const items: readonly unknown[] = value.tool_calls;
  if (items.length === 0) return undefined;

  const offered = new Set(tools.map((tool) => tool.name));
  const calls: ToolCall[] = [];
  for (const [n, item] of items.entries()) {
    if (typeof item !== 'object' || item === null || !('name' in item)) return undefined;
    const { name } = item;
    if (typeof name !== 'string' || !offered.has(name)) return undefined;
    const args = 'arguments' in item ? item.arguments : {};
    calls.push({
      id: `json_call_${String(firstNumber + n)}`,
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
    });
  }
  return calls;
}

/** Calls are numbered after those already in the conversation, so each id is used once. */
function firstCallNumber(messages: readonly ChatMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role === 'assistant') count += message.toolCalls?.length ?? 0;
  }
  return count;
}
