import {
  ConversationSchema,
  MemoryListSchema,
  MessageListSchema,
  ModelListSchema,
} from '@nexus/shared';
import type { APIRequestContext } from '@playwright/test';
import { expect as baseExpect, test } from './fixtures';
import { answerText, only, postStream, send, type Arrival } from './support/stream';
import { asUser, type TestUser } from './support/supabase';

/*
 * Tasks, live (`pnpm e2e:live`, see playwright.live.config.ts): a real model calling NEXUS's
 * tools, through the Worker and the local database. One run asks two short, harmless questions,
 * each in two model requests, and for two titles: about six free requests. Saving a memory needs
 * Workers AI for its embedding, so that check is skipped when Workers AI is off.
 */

/** A real model takes a few seconds for each request, and a task makes more than one. */
const expect = baseExpect.configure({ timeout: 60_000 });

async function newConversation(request: APIRequestContext, user: TestUser): Promise<string> {
  const created = await request.post('/api/v1/conversations', {
    headers: { authorization: user.bearer },
    data: {},
  });
  expect(created.status()).toBe(201);
  return ConversationSchema.parse(await created.json()).id;
}

async function savedMessages(request: APIRequestContext, user: TestUser, id: string) {
  const listed = await request.get(`/api/v1/conversations/${id}/messages`, {
    headers: { authorization: user.bearer },
  });
  expect(listed.status()).toBe(200);
  return MessageListSchema.parse(await listed.json()).messages;
}

async function savedMemories(request: APIRequestContext, user: TestUser) {
  const listed = await request.get('/api/v1/memories', {
    headers: { authorization: user.bearer },
  });
  expect(listed.status()).toBe(200);
  return MemoryListSchema.parse(await listed.json()).memories;
}

/** A run's row and its steps, read with the user's own token, as any client could. */
async function savedRun(user: TestUser, runId: string) {
  const runs = await asUser(
    user,
    `/agent_runs?id=eq.${runId}&select=status,tool_calls,message_id,error_code`,
  );
  const steps = await asUser(
    user,
    `/tool_executions?run_id=eq.${runId}&select=step,kind,tool_id,status,action&order=step`,
  );
  expect(runs.status).toBe(200);
  expect(steps.status).toBe(200);
  const run: unknown = await runs.json();
  const executions: unknown = await steps.json();
  return { runs: run, steps: executions };
}

/** For whoever runs this by hand: what the stream showed, and when. */
function timeline(arrivals: readonly Arrival[]): string {
  const at = (ms: number) => `${(ms / 1_000).toFixed(2)} s`;
  return arrivals
    .flatMap(({ event, at: ms }) => {
      switch (event.type) {
        case 'meta':
          return [`${at(ms)} model: ${event.model?.id ?? 'none'}`];
        case 'fallback':
          return [`${at(ms)} fallback to ${event.model.id} (${event.reason})`];
        case 'step': {
          const what = event.tool ?? event.kind;
          const summary = event.summary === undefined ? '' : `: ${event.summary}`;
          return [`${at(ms)} step ${String(event.step)} ${what} ${event.status}${summary}`];
        }
        case 'approval_required':
          return [`${at(ms)} asks: ${event.action}`];
        case 'checks':
          return [`${at(ms)} checks: ${event.checks.map((check) => check.label).join('; ')}`];
        case 'error':
          return [`${at(ms)} error: ${event.error.message}`];
        case 'done':
          return [`${at(ms)} done: ${event.status}`];
        default:
          return [];
      }
    })
    .join('\n');
}

test('a task works a sum out with the calculator, and the run is saved', async ({
  member,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? '').origin;
  const id = await newConversation(request, member);

  const arrivals = await send(origin, member, id, 'What is 17.5% of 4,286?');
  console.log(`What is 17.5% of 4,286?\n${timeline(arrivals)}`);
  expect(only(arrivals, 'error')).toEqual([]);
  expect(only(arrivals, 'done')).toEqual([{ type: 'done', status: 'complete' }]);
  const [meta] = only(arrivals, 'meta');

  // The model called the calculator, and the user saw the step start and end.
  const steps = only(arrivals, 'step');
  const call = steps.find((step) => step.kind === 'tool' && step.status === 'succeeded');
  expect(call).toMatchObject({ tool: 'calculator' });
  expect(steps.filter((step) => step.step === call?.step).map((step) => step.status)).toEqual([
    'running',
    'succeeded',
  ]);
  const answer = answerText(arrivals);
  expect(answer).toMatch(/750\.05/);

  // Saved as the app showed it.
  const messages = await savedMessages(request, member, id);
  expect(messages.find((message) => message.id === meta?.assistantMessageId)).toMatchObject({
    content: answer,
    status: 'complete',
  });

  // The run and its steps are in the database.
  const saved = await savedRun(member, call?.runId ?? '');
  expect(saved.runs).toMatchObject([
    { status: 'succeeded', message_id: meta?.assistantMessageId, error_code: null },
  ]);
  expect(saved.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        step: call?.step,
        kind: 'tool',
        tool_id: 'calculator',
        status: 'succeeded',
      }),
    ]),
  );
});

test('a task asks before it saves a memory, and carries on once approved', async ({
  member,
  request,
  baseURL,
}) => {
  const headers = { authorization: member.bearer };
  const listed = await request.get('/api/v1/models', { headers });
  const { models } = ModelListSchema.parse(await listed.json());
  test.skip(
    !models.some((model) => model.provider === 'workers-ai'),
    'Saving a memory needs Workers AI, which is off: set CLOUDFLARE_API_TOKEN to turn it on.',
  );
  const origin = new URL(baseURL ?? '').origin;
  const id = await newConversation(request, member);

  // 1. The model asks to save the memory, and the answer stops to wait for the user.
  const message = 'Remember that I prefer green tea to coffee.';
  const first = await send(origin, member, id, message);
  console.log(`${message}\n${timeline(first)}`);
  expect(only(first, 'error')).toEqual([]);
  const [approval] = only(first, 'approval_required');
  expect(approval).toMatchObject({ tool: 'save_memory' });
  expect(approval?.action).toMatch(/green tea/i);
  expect(only(first, 'done')).toEqual([{ type: 'done', status: 'paused' }]);
  const [meta] = only(first, 'meta');
  const runId = approval?.runId ?? '';

  // Nothing is saved yet, and the run waits in the database with the exact action shown.
  expect(await savedMemories(request, member)).toEqual([]);
  const waiting = await savedRun(member, runId);
  expect(waiting.runs).toMatchObject([{ status: 'awaiting_approval' }]);
  expect(waiting.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        step: approval?.step,
        tool_id: 'save_memory',
        status: 'awaiting_approval',
        action: approval?.action,
      }),
    ]),
  );

  // 2. Approved: the memory is saved, and the model finishes its answer.
  const second = await postStream(origin, member, `/api/v1/conversations/${id}/runs/${runId}`, {
    decision: 'approve',
  });
  console.log(`Approved.\n${timeline(second)}`);
  expect(only(second, 'error')).toEqual([]);
  expect(only(second, 'done')).toEqual([{ type: 'done', status: 'complete' }]);
  expect(only(second, 'step')).toContainEqual(
    expect.objectContaining({ step: approval?.step, tool: 'save_memory', status: 'succeeded' }),
  );

  const memories = await savedMemories(request, member);
  expect(memories.map((memory) => memory.content)).toContainEqual(
    expect.stringMatching(/green tea/i),
  );

  // The answer was saved as the app showed it, across both requests.
  const shown = answerText([...first, ...second]);
  expect(shown).not.toBe('');
  const messages = await savedMessages(request, member, id);
  expect(messages.find((saved) => saved.id === meta?.assistantMessageId)).toMatchObject({
    content: shown,
    status: 'complete',
  });
  const done = await savedRun(member, runId);
  expect(done.runs).toMatchObject([{ status: 'succeeded', error_code: null }]);
  expect(done.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        step: approval?.step,
        tool_id: 'save_memory',
        status: 'succeeded',
      }),
    ]),
  );
});
