import { describe, expect, it } from 'vitest';
import {
  createSseParser,
  encodeSseEvent,
  parseStreamEvent,
  SSE_HEARTBEAT,
  StreamEventSchema,
  type SseMessage,
  type StreamEvent,
} from '../src/sse';

const sampleEvents: StreamEvent[] = [
  {
    type: 'meta',
    conversationId: 'c1',
    userMessageId: 'u1',
    assistantMessageId: 'a1',
    model: { id: 'groq:openai/gpt-oss-120b', provider: 'groq' },
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  },
  {
    type: 'fallback',
    model: { id: 'workers-ai:@cf/openai/gpt-oss-120b', provider: 'workers-ai' },
    from: 'groq:openai/gpt-oss-120b',
    reason: 'rate_limited',
  },
  { type: 'delta', text: 'Hello "world"\nwith newline and ünïcödé' },
  {
    type: 'step',
    runId: 'r1',
    step: 0,
    kind: 'tool',
    tool: 'search_documents',
    status: 'succeeded',
    summary: 'Found 3 passages in 2 documents',
    input: { query: 'notice period' },
    output: { passages: [1, 2, 3] },
    latencyMs: 412,
  },
  { type: 'step', runId: 'r1', step: 1, kind: 'check', status: 'running' },
  {
    type: 'approval_required',
    runId: 'r1',
    step: 2,
    tool: 'save_memory',
    action: 'Save to your memory: “Prefers metric units”',
    input: { content: 'Prefers metric units', kind: 'preference' },
  },
  { type: 'continue', runId: 'r1' },
  { type: 'revised', content: 'The library opens at 9 am [1].' },
  {
    type: 'citations',
    citations: [
      { n: 1, sourceType: 'web', title: 'Example', url: 'https://example.com/a', snippet: 'quote' },
      {
        n: 2,
        sourceType: 'chunk',
        title: 'Report.pdf',
        documentId: 'd1',
        page: 3,
        passage: 4,
        snippet: 'text',
        verified: true,
      },
    ],
  },
  {
    type: 'checks',
    checks: [{ id: 'citations', label: '3/3 citations verified', status: 'pass' }],
  },
  { type: 'title', title: 'Rust’s speed, explained' },
  {
    type: 'memories',
    memories: [
      { id: '00000000-0000-4000-8000-0000000000e1', kind: 'preference', content: 'Prefers metric' },
    ],
  },
  { type: 'usage', inputTokens: 1200, outputTokens: 340, firstTokenMs: 410, totalMs: 2900 },
  {
    type: 'error',
    error: { code: 'provider_unavailable', message: 'Try again', traceId: 't', retryable: true },
  },
  { type: 'done', status: 'complete' },
  { type: 'done', status: 'paused' },
];

function collect(chunks: string[]): SseMessage[] {
  const messages: SseMessage[] = [];
  const parser = createSseParser((m) => messages.push(m));
  for (const chunk of chunks) parser.push(chunk);
  return messages;
}

describe('encodeSseEvent / parseStreamEvent', () => {
  it('round-trips every event type', () => {
    const wire = sampleEvents.map(encodeSseEvent).join('');
    const decoded = collect([wire]).map(parseStreamEvent);
    expect(decoded).toEqual(sampleEvents);
  });

  it('covers every event type in its samples', () => {
    const types = new Set(sampleEvents.map((event) => event.type));
    expect([...types].sort()).toEqual(
      StreamEventSchema.options.map((option) => option.shape.type.value).sort(),
    );
  });

  it('accepts a meta event with no model, for a turn no model could take', () => {
    const meta = {
      type: 'meta',
      conversationId: 'c1',
      userMessageId: 'u1',
      assistantMessageId: 'a1',
      traceId: 't',
    };
    expect(StreamEventSchema.parse(meta)).toEqual(meta);
  });

  it('accepts only the known fallback reasons', () => {
    const fallback = {
      type: 'fallback',
      model: { id: 'workers-ai:@cf/openai/gpt-oss-120b', provider: 'workers-ai' },
      from: 'groq:openai/gpt-oss-120b',
    };
    expect(StreamEventSchema.safeParse({ ...fallback, reason: 'region' }).success).toBe(true);
    expect(StreamEventSchema.safeParse({ ...fallback, reason: 'broken' }).success).toBe(false);
  });

  it('rejects a payload whose type does not match the SSE event name', () => {
    expect(() =>
      parseStreamEvent({ event: 'done', data: JSON.stringify({ type: 'delta', text: 'x' }) }),
    ).toThrow(/does not match/);
  });

  it('rejects unknown event types and invalid fields', () => {
    expect(StreamEventSchema.safeParse({ type: 'surprise' }).success).toBe(false);
    expect(
      StreamEventSchema.safeParse({
        type: 'usage',
        inputTokens: -1,
        outputTokens: 0,
        firstTokenMs: 0,
        totalMs: 0,
      }).success,
    ).toBe(false);
    expect(
      StreamEventSchema.safeParse({
        type: 'citations',
        citations: [
          { n: 1, sourceType: 'web', title: 't', url: 'javascript:alert(1)', snippet: '' },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('createSseParser', () => {
  const wire = sampleEvents.map(encodeSseEvent).join('');

  it('handles a stream split at every possible character boundary', () => {
    const oneCharChunks = Array.from(wire);
    expect(collect(oneCharChunks).map(parseStreamEvent)).toEqual(sampleEvents);
  });

  it('handles CRLF line endings, including a CR/LF pair split across chunks', () => {
    const crlf = wire.replaceAll('\n', '\r\n');
    const mid = crlf.indexOf('\r\n') + 1; // split between \r and \n
    const messages = collect([crlf.slice(0, mid), crlf.slice(mid)]);
    expect(messages.map(parseStreamEvent)).toEqual(sampleEvents);
  });

  it('ignores comments such as heartbeats', () => {
    const messages = collect([SSE_HEARTBEAT, encodeSseEvent({ type: 'done', status: 'complete' })]);
    expect(messages).toHaveLength(1);
  });

  it('joins multi-line data fields with newlines and defaults the event name', () => {
    expect(collect(['data: a\ndata: b\n\n'])).toEqual([{ event: 'message', data: 'a\nb' }]);
  });

  it('keeps a value without the optional space after the colon', () => {
    expect(collect(['event:delta\ndata:{"x":1}\n\n'])).toEqual([
      { event: 'delta', data: '{"x":1}' },
    ]);
  });

  it('does not dispatch an unterminated trailing message', () => {
    expect(collect(['event: delta\ndata: {"type":"delta","text":"x"}\n'])).toEqual([]);
  });
});
