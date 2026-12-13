import type { AgentStep } from '@nexus/core';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { systemRepo, type RunCheckpoint } from '../src/db/system-repo';
import { interceptFetch, json, unexpected, USER_ID, type RecordedRequest } from './helpers/auth';

const RUN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const CONVERSATION_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MESSAGE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

afterEach(() => {
  vi.restoreAllMocks();
});

const bodyOf = (request: RecordedRequest | undefined) =>
  JSON.parse(request?.body ?? 'null') as {
    p_owner_id: string;
    p_run_id: string;
    p_run: Record<string, unknown>;
    p_steps: Record<string, unknown>[];
    p_answer?: string;
  };

/** agent_checkpoint as the database answers: with the status it was given. */
function checkpoints(respond = (request: RecordedRequest) => json(bodyOf(request).p_run.status)) {
  return interceptFetch((request) =>
    request.url.pathname === '/rest/v1/rpc/agent_checkpoint'
      ? respond(request)
      : unexpected(request),
  );
}

const step = (n: number, overrides: Partial<AgentStep> = {}): AgentStep => ({
  step: n,
  kind: 'tool',
  tool: 'calculator',
  callId: `call_${String(n)}`,
  input: { expression: '1 + 1' },
  output: { expression: '1 + 1', result: '2' },
  summary: 'Calculated 1 + 1 = 2',
  status: 'succeeded',
  latencyMs: 1.4,
  ...overrides,
});

const START: RunCheckpoint['start'] = {
  conversationId: CONVERSATION_ID,
  messageId: MESSAGE_ID,
  goal: 'Add them up',
  traceId: 'a'.repeat(32),
  maxIterations: 8,
  memoryIds: [],
};

describe('agentCheckpoint', () => {
  it('saves many steps in batches of 50, and where the run stands with the last', async () => {
    const requests = checkpoints();

    const status = await systemRepo(env).agentCheckpoint(USER_ID, RUN_ID, {
      status: 'paused',
      start: START,
      plan: null,
      iterations: 4,
      toolCalls: 12,
      passageIds: [],
      state: { version: 1 },
      steps: Array.from({ length: 60 }, (_, n) => step(n)),
      answer: 'So far',
    });

    expect(status).toBe('paused');
    expect(requests).toHaveLength(2);
    const [first, last] = requests.map(bodyOf);
    // The first batch starts the run, and only adds steps.
    expect(first?.p_run).toEqual({
      status: 'running',
      conversation_id: CONVERSATION_ID,
      message_id: MESSAGE_ID,
      goal: 'Add them up',
      trace_id: 'a'.repeat(32),
      max_iterations: 8,
      memory_ids: [],
    });
    expect(first?.p_steps).toHaveLength(50);
    expect(first?.p_answer).toBeUndefined();
    // The last says where the run stands, and keeps the answer so far.
    expect(last?.p_run).toEqual({
      status: 'paused',
      plan: null,
      iterations: 4,
      tool_calls: 12,
      passage_ids: [],
      state: { version: 1 },
    });
    expect(last?.p_steps).toHaveLength(10);
    expect(last?.p_answer).toBe('So far');
    expect(last?.p_steps[0]).toEqual({
      step: 50,
      kind: 'tool',
      tool: 'calculator',
      call_id: 'call_50',
      input: { expression: '1 + 1' },
      output: { expression: '1 + 1', result: '2' },
      summary: 'Calculated 1 + 1 = 2',
      status: 'succeeded',
      latency_ms: 1,
    });
  });

  it('saves only what JSON in the database can hold', async () => {
    const requests = checkpoints();

    await systemRepo(env).agentCheckpoint(USER_ID, RUN_ID, {
      status: 'running',
      steps: [
        step(0, {
          kind: 'plan',
          tool: undefined,
          callId: undefined,
          input: { steps: ['Split a\ud83d b'] },
          output: { ratio: Number.NaN, total: Number.POSITIVE_INFINITY },
        }),
      ],
    });

    const [saved] = bodyOf(requests[0]).p_steps;
    // A lone surrogate, which Postgres refuses in JSON, becomes the replacement character.
    expect(saved?.input).toEqual({ steps: ['Split a\uFFFD b'] });
    expect(saved?.output).toEqual({ ratio: null, total: null });
    expect(saved).not.toHaveProperty('tool');
  });

  it('reports a run whose answer closed before it started as cancelled', async () => {
    checkpoints(() =>
      json(
        { code: 'P0001', message: 'answer_not_open', details: null, hint: null },
        { status: 400 },
      ),
    );

    const status = await systemRepo(env).agentCheckpoint(USER_ID, RUN_ID, {
      status: 'succeeded',
      start: START,
      steps: [step(0)],
    });

    expect(status).toBe('cancelled');
  });

  it('stops at the first batch that finds the run ended', async () => {
    const requests = checkpoints(() => json('cancelled'));

    const status = await systemRepo(env).agentCheckpoint(USER_ID, RUN_ID, {
      status: 'succeeded',
      steps: Array.from({ length: 60 }, (_, n) => step(n)),
    });

    expect(status).toBe('cancelled');
    expect(requests).toHaveLength(1);
  });
});
