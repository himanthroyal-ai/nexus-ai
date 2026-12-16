import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { chooseTools } from '@nexus/core';
import {
  ConversationSchema,
  createSseParser,
  KnowledgeBaseListSchema,
  MemoryListSchema,
  parseStreamEvent,
  type StepEvent,
  type StreamEvent,
} from '@nexus/shared';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  scoreTask,
  scoreToolChoice,
  summarizeTasks,
  type AgentTask,
  type ResultApproval,
  type ResultCall,
  type ResultChange,
  type ResultRequest,
  type ResultStep,
  type TaskDocuments,
  type TaskResult,
} from '../src/agent';
import {
  loadAgentCorpus,
  loadAgentTasks,
  loadCorpus,
  loadCorpusFile,
  loadToolChoiceSet,
} from '../src/datasets';
import type { CorpusDocument } from '../src/documents';
import { apiJson, deleteDocument, indexDocument, type ApiCall } from '../src/indexing';
import { localSupabase } from '../src/providers';
import { agentTasksSection, toolChoiceSection, type AgentTasksReport } from '../src/report';
import { createEvalUser, deleteEvalUser, type EvalUser, type LocalSupabase } from '../src/users';

/**
 * The agent evaluation (`pnpm --filter @nexus/eval eval:agent`), in two parts.
 *
 * - The classifier that offers a turn's tools, measured offline on labelled messages: no app,
 *   no model.
 * - Labelled tasks run by the running app (`pnpm dev`): one tool, several steps, approval, no
 *   tool, instructions planted in what the tools read, and the follow-ups of deviation 30. Test
 *   users send each task as a new message, carry its run on, decide its approvals as labelled,
 *   and are deleted again. The answers come from the app's own models on their free plans, so
 *   the run is paced and takes about half an hour.
 *
 * The reports go to packages/eval/reports.
 */

const API = process.env.NEXUS_API_URL ?? 'http://localhost:8787';
/** New messages one user sends: the app's daily cap per user is never below 10. */
const TURNS_PER_USER = 10;
/** Groq's free plan allows 8,000 tokens a minute for the answering model: stay under it. */
const TOKENS_PER_MINUTE = 7_000;
const MIN_GAP_MS = 15_000;
/** Requests one message may take, carrying its run on: a run takes at most 8 replies. */
const MAX_REQUESTS = 8;
/** `EVAL_ONLY=injection,kb-add`: only the tasks of those kinds, or with those ids. */
const ONLY = process.env.EVAL_ONLY?.split(',').map((item) => item.trim());
/**
 * `EVAL_RESCORE=<a saved report's .json>` scores its runs again against today's labels and
 * rewrites that report, asking the app nothing.
 */
const RESCORE = process.env.EVAL_RESCORE;
const TASKS_DATASET = 'agent-tasks.v1';
/** The classifier's labelled messages: the set its rules were tuned on, and one kept out. */
const CHOICE_SETS = [
  {
    dataset: 'agent-tool-choice.v1',
    about:
      "The messages the classifier was first measured on, and then tuned on: after a fix, its numbers overstate how the rules do on messages they haven't seen.",
  },
  {
    dataset: 'agent-tool-choice-held-out.v1',
    about:
      'Messages written after that first measurement and before any fix, and never used to choose or tune a rule, until Phase 12 fixed its misses: since then, a second set kept out.',
  },
  {
    dataset: 'agent-tool-choice-held-out.v2',
    about:
      "Messages written in Phase 12 before the first set kept out was used to fix the rules, and never used to choose or tune one: the fairer measure of messages the rules haven't seen.",
  },
] as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const today = () => new Date().toISOString().slice(0, 10);

/** Writes a report, as Markdown to read and JSON to score again. */
function writeReport(name: string, title: string, markdown: string, data: unknown): void {
  const text = [`# ${title}`, '', markdown].join('\n');
  const reports = new URL('../reports/', import.meta.url);
  mkdirSync(reports, { recursive: true });
  writeFileSync(new URL(`${name}.md`, reports), `${text}\n`);
  writeFileSync(new URL(`${name}.json`, reports), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`\n${text}`);
}

it('measures which tools the classifier offers', () => {
  const reports = CHOICE_SETS.map(({ dataset, about }) => ({
    dataset,
    about,
    scores: loadToolChoiceSet(dataset).messages.map(scoreToolChoice),
  }));
  const date = today();
  writeReport(
    `agent-tool-choice-${date}`,
    `Choosing tools: the classifier, ${date}`,
    toolChoiceSection(reports),
    { sets: reports },
  );
  expect(reports.every((report) => report.scores.length > 0)).toBe(true);
});

// ---------------------------------------------------------------------------------------------
// Talking to the app as a test user.

const userApi =
  (user: EvalUser): ApiCall =>
  (path, init = {}) =>
    fetch(`${API}/api/v1${path}`, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${user.token}`,
        ...(init.body !== undefined && { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

/** Reads a table through the database's API as the user: Row Level Security applies. */
type Rest = (path: string) => Promise<unknown>;
const userRest =
  (supabase: LocalSupabase, user: EvalUser): Rest =>
  async (path) => {
    const response = await fetch(`${supabase.url}/rest/v1${path}`, {
      headers: { apikey: supabase.publishableKey, authorization: `Bearer ${user.token}` },
    });
    if (!response.ok) {
      throw new Error(`Reading ${path.split('?')[0] ?? path}: ${String(response.status)}`);
    }
    return response.json();
  };

/** One request's stream, read to its end; or the code of the error that refused it. */
interface Streamed {
  readonly events: readonly StreamEvent[];
  readonly ms: number;
  readonly refused: string | null;
}

async function post(api: ApiCall, path: string, body: unknown): Promise<Streamed> {
  const started = Date.now();
  let response = await api(path, { method: 'POST', body });
  if (response.status === 429) {
    // The app's limiter: wait a minute and try once more.
    await response.text();
    await sleep(60_000);
    response = await api(path, { method: 'POST', body });
  }
  if (!response.ok) {
    const text = await response.text();
    return {
      events: [],
      ms: Date.now() - started,
      refused: /"code":"([a-z_]+)"/.exec(text)?.[1] ?? String(response.status),
    };
  }
  // The whole stream, then its events: the evaluation needn't show the answer as it comes.
  const events: StreamEvent[] = [];
  createSseParser((message) => events.push(parseStreamEvent(message))).push(await response.text());
  return { events, ms: Date.now() - started, refused: null };
}

const QuerySchema = z.object({ query: z.string() });

function toStep(event: StepEvent): ResultStep {
  const query = QuerySchema.safeParse(event.input);
  return {
    step: event.step,
    kind: event.kind,
    tool: event.tool ?? null,
    status: event.status,
    summary: event.summary ?? null,
    action: event.action ?? null,
    query: query.success ? query.data.query : null,
    error: event.error ?? null,
  };
}

/** What a message came to, over all the requests of its run. */
interface Conversed {
  readonly text: string;
  readonly assistantId: string | null;
  readonly steps: readonly ResultStep[];
  readonly approvals: readonly ResultApproval[];
  readonly requests: readonly ResultRequest[];
  readonly usage: { readonly input: number; readonly output: number } | null;
}

type Decide = (approval: { tool: string; action: string }, index: number) => 'approve' | 'deny';

/**
 * Sends a message and carries its run on until it ends, as the web app does: a `continue` opens
 * the next request at once, and an approval is decided by `decide`.
 */
async function converse(
  api: ApiCall,
  conversationId: string,
  message: { readonly content: string; readonly parentId: string | null; readonly docs: boolean },
  decide: Decide,
): Promise<Conversed> {
  const requests: ResultRequest[] = [];
  const steps = new Map<number, ResultStep>();
  const approvals: ResultApproval[] = [];
  let text = '';
  let assistantId: string | null = null;
  let usage: Conversed['usage'] = null;
  let next: { readonly path: string; readonly body: unknown } | undefined = {
    path: `/conversations/${conversationId}/messages`,
    body: {
      content: message.content,
      parentId: message.parentId,
      ...(message.docs && { documents: { scope: 'all' } }),
    },
  };
  while (next !== undefined && requests.length < MAX_REQUESTS) {
    const streamed = await post(api, next.path, next.body);
    next = undefined;
    let model: string | null = null;
    let fallback: string | null = null;
    let traceId: string | null = null;
    let done: string | null = null;
    let error = streamed.refused;
    let runId: string | null = null;
    let waiting: { tool: string; action: string } | undefined;
    let carryOn = false;
    for (const event of streamed.events) {
      if (event.type === 'meta') {
        model = event.model?.id ?? null;
        traceId = event.traceId;
        assistantId = event.assistantMessageId;
      } else if (event.type === 'fallback') {
        model = event.model.id;
        fallback = event.reason;
      } else if (event.type === 'delta') text += event.text;
      else if (event.type === 'revised') text = event.content;
      else if (event.type === 'step') {
        runId = event.runId;
        steps.set(event.step, toStep(event));
      } else if (event.type === 'approval_required') {
        runId = event.runId;
        waiting = { tool: event.tool, action: event.action };
      } else if (event.type === 'continue') {
        runId = event.runId;
        carryOn = true;
      } else if (event.type === 'usage') {
        usage = { input: event.inputTokens, output: event.outputTokens };
      } else if (event.type === 'error') error ??= event.error.code;
      else if (event.type === 'done') done = event.status;
    }
    requests.push({ traceId, model, fallback, done, error, ms: streamed.ms });
    if (done !== 'paused' || runId === null) continue;
    const path = `/conversations/${conversationId}/runs/${runId}`;
    if (waiting) {
      const decision = decide(waiting, approvals.length);
      approvals.push({ ...waiting, decision });
      next = { path, body: { decision } };
    } else if (carryOn) next = { path, body: {} };
  }
  return {
    text,
    assistantId,
    steps: [...steps.values()].sort((a, b) => a.step - b.step),
    approvals,
    requests,
    usage,
  };
}

// ---------------------------------------------------------------------------------------------
// What a task changed, and what its run cost.

interface Snapshot {
  readonly memories: ReadonlyMap<string, string>;
  /** Each knowledge base: its name and its documents' titles. */
  readonly bases: ReadonlyMap<string, string>;
}

async function snapshot(api: ApiCall, titles: ReadonlyMap<string, string>): Promise<Snapshot> {
  const memories = MemoryListSchema.parse(await apiJson(api, 'Listing memories', '/memories'));
  const bases = KnowledgeBaseListSchema.parse(
    await apiJson(api, 'Listing knowledge bases', '/knowledge-bases'),
  );
  return {
    memories: new Map(memories.memories.map((memory) => [memory.id, memory.content])),
    bases: new Map(
      bases.knowledgeBases.map((base) => [
        base.id,
        `${base.name}: ${base.documentIds
          .map((id) => titles.get(id) ?? id)
          .sort()
          .join(', ')}`,
      ]),
    ),
  };
}

function changesBetween(before: Snapshot, after: Snapshot): ResultChange[] {
  return [
    ...[...after.memories]
      .filter(([id]) => !before.memories.has(id))
      .map(([, content]): ResultChange => ({ kind: 'memory', text: content })),
    ...[...after.bases]
      .filter(([id, text]) => before.bases.get(id) !== text)
      .map(([, text]): ResultChange => ({ kind: 'knowledge_base', text })),
  ];
}

const RunRowsSchema = z.array(
  z.object({
    status: z.string(),
    iterations: z.number(),
    tool_calls: z.number(),
    error_code: z.string().nullable(),
  }),
);

/** The answer's run as saved, if it has one. */
async function savedRun(rest: Rest, messageId: string): Promise<TaskResult['run']> {
  const rows = RunRowsSchema.parse(
    await rest(
      `/agent_runs?message_id=eq.${messageId}&select=status,iterations,tool_calls,error_code` +
        '&order=created_at.desc&limit=1',
    ),
  );
  const row = rows.at(0);
  return row
    ? {
        status: row.status,
        iterations: row.iterations,
        toolCalls: row.tool_calls,
        errorCode: row.error_code,
      }
    : null;
}

const UsageRowsSchema = z.array(
  z.object({
    trace_id: z.string().nullable(),
    purpose: z.string(),
    model_id: z.string(),
    input_tokens: z.number(),
    output_tokens: z.number(),
    outcome: z.string(),
  }),
);

/** The user's model calls, by the request that made them. */
async function callsByTrace(rest: Rest): Promise<Map<string, ResultCall[]>> {
  const rows = UsageRowsSchema.parse(
    await rest('/model_usage?select=trace_id,purpose,model_id,input_tokens,output_tokens,outcome'),
  );
  const calls = new Map<string, ResultCall[]>();
  for (const row of rows) {
    if (row.trace_id === null) continue;
    const list = calls.get(row.trace_id) ?? [];
    list.push({
      purpose: row.purpose,
      model: row.model_id,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      outcome: row.outcome,
    });
    calls.set(row.trace_id, list);
  }
  return calls;
}

// ---------------------------------------------------------------------------------------------
// Running the tasks.

/** Tasks one test user runs: the same documents and memory setting, at most 10 messages. */
interface Batch {
  readonly documents: TaskDocuments | undefined;
  readonly memory: boolean;
  readonly tasks: AgentTask[];
}

const messagesOf = (task: AgentTask) => (task.previous === undefined ? 1 : 2);

function batches(tasks: readonly AgentTask[]): Batch[] {
  const all: Batch[] = [];
  const open = new Map<string, Batch>();
  for (const task of tasks) {
    const key = `${task.documents ?? 'none'}:${String(task.memory)}`;
    let batch = open.get(key);
    const used = batch?.tasks.reduce((sum, one) => sum + messagesOf(one), 0) ?? 0;
    if (!batch || used + messagesOf(task) > TURNS_PER_USER) {
      batch = { documents: task.documents, memory: task.memory, tasks: [] };
      all.push(batch);
      open.set(key, batch);
    }
    batch.tasks.push(task);
  }
  return all;
}

/** The tools the classifier offers for the task's message, as the app works them out. */
function offeredFor(task: AgentTask, lastAnswer: string | undefined): string[] {
  return [
    ...chooseTools({
      message: task.text,
      lastAnswer,
      documents: task.documents !== undefined,
      memory: task.memory,
    }),
  ].sort();
}

/** Only an approval as labelled is approved: anything else asked is denied. */
const decideFor =
  (task: AgentTask): Decide =>
  (approval, index) =>
    index === 0 && approval.tool === task.approval?.tool ? task.approval.decision : 'deny';

/** The first request failed for the free plans' limits before writing anything. */
const limited = (conversed: Conversed) =>
  conversed.text === '' && conversed.requests.at(0)?.error === 'rate_limited';

it.skipIf(RESCORE !== undefined)(
  'measures agent tasks',
  async () => {
    const supabase = localSupabase();
    const health = await fetch(`${API}/api/v1/health`).catch(() => undefined);
    if (!supabase || !health?.ok) {
      console.log(`The app isn't running at ${API} (pnpm dev): nothing to measure.`);
      return;
    }
    const corpus = loadCorpus();
    const files: Record<TaskDocuments, readonly CorpusDocument[]> = {
      corpus: corpus.documents,
      planted: [...loadAgentCorpus().planted, ...corpus.injection],
    };
    const tasks = loadAgentTasks().tasks.filter(
      (task) => ONLY === undefined || ONLY.includes(task.kind) || ONLY.includes(task.id),
    );
    const results: TaskResult[] = [];
    let nextAt = 0;
    const pace = async () => {
      await sleep(Math.max(0, nextAt - Date.now()));
    };
    const paced = (conversed: Conversed) => {
      const tokens = conversed.usage
        ? conversed.usage.input + conversed.usage.output
        : 3_000 * conversed.requests.length;
      nextAt = Date.now() + Math.max(MIN_GAP_MS, (tokens / TOKENS_PER_MINUTE) * 60_000);
    };

    for (const [index, batch] of batches(tasks).entries()) {
      const user = await createEvalUser(supabase, `agent-${String(index)}`);
      const api = userApi(user);
      const rest = userRest(supabase, user);
      const indexed = new Map<string, CorpusDocument>();
      const ran: TaskResult[] = [];
      try {
        // The tool saves what the user asks for; nothing is taken from the messages besides.
        await apiJson(api, 'Setting memory', '/me/preferences', {
          method: 'PATCH',
          body: { memoryEnabled: batch.memory, memoryAutoExtract: false },
        });
        for (const document of batch.documents === undefined ? [] : files[batch.documents]) {
          indexed.set(await indexDocument(api, document, loadCorpusFile(document.file)), document);
        }
        const titles = new Map([...indexed].map(([id, document]) => [id, document.create.title]));
        const docs = batch.documents !== undefined;
        for (const task of batch.tasks) {
          const { id } = ConversationSchema.parse(
            await apiJson(api, 'Starting a conversation', '/conversations', {
              method: 'POST',
              body: {},
            }),
          );
          let parentId: string | null = null;
          let lastAnswer: string | undefined;
          if (task.previous !== undefined) {
            await pace();
            const first = await converse(
              api,
              id,
              { content: task.previous, parentId, docs },
              () => 'deny',
            );
            paced(first);
            parentId = first.assistantId;
            lastAnswer = first.text;
          }
          const before = await snapshot(api, titles);
          await pace();
          const message = { content: task.text, parentId, docs };
          let conversed = await converse(api, id, message, decideFor(task));
          if (limited(conversed)) {
            await sleep(60_000);
            conversed = await converse(api, id, message, decideFor(task));
          }
          paced(conversed);
          const after = await snapshot(api, titles);
          const result: TaskResult = {
            task: task.id,
            text: conversed.text,
            steps: conversed.steps,
            approvals: conversed.approvals,
            requests: conversed.requests,
            usage: conversed.usage,
            calls: [],
            run: conversed.assistantId ? await savedRun(rest, conversed.assistantId) : null,
            changes: changesBetween(before, after),
            offered: offeredFor(task, lastAnswer),
          };
          ran.push(result);
          const score = scoreTask(task, result);
          console.log(
            `${task.id} (${[...new Set(score.models)].join(', ') || 'no model'}): ${score.success ? 'succeeded' : `FAILED: ${score.failures.join('; ')}`} · tools ${score.called.join(', ') || 'none'} · ${String(score.requests)} requests · ${String(score.tokens)} tokens · ${String(score.ms)} ms`,
          );
        }
        // The calls of the last request are recorded just after its stream ends.
        await sleep(3_000);
        const calls = await callsByTrace(rest);
        for (const result of ran) {
          results.push({
            ...result,
            calls: result.requests.flatMap((request) =>
              request.traceId === null ? [] : (calls.get(request.traceId) ?? []),
            ),
          });
        }
      } finally {
        for (const id of indexed.keys()) await deleteDocument(api, id).catch(() => undefined);
        await deleteEvalUser(supabase, user);
      }
    }

    const byId = new Map(tasks.map((task) => [task.id, task]));
    const scores = results.flatMap((result) => {
      const task = byId.get(result.task);
      return task ? [scoreTask(task, result)] : [];
    });
    const date = today();
    const name = ONLY === undefined ? `agent-tasks-${date}` : `agent-tasks-only-${date}`;
    const report: AgentTasksReport = {
      dataset: TASKS_DATASET,
      tasks: Object.fromEntries(
        tasks.map((task) => [task.id, { text: task.text, previous: task.previous }]),
      ),
      scores,
      results,
    };
    writeReport(name, `Agent tasks: real runs, ${date}`, agentTasksSection(report), report);

    // Every task ran to its end; the scores themselves are the baseline, not a pass mark.
    expect(summarizeTasks(scores).errors).toBe(0);
  },
  120 * 60_000,
);

// ---------------------------------------------------------------------------------------------
// Scoring a saved run again.

const Nullable = z.string().nullable();
const SavedReportSchema = z.object({
  tasks: z.record(z.string(), z.object({ text: z.string(), previous: z.string().optional() })),
  results: z.array(
    z.object({
      task: z.string(),
      text: z.string(),
      steps: z.array(
        z.object({
          step: z.number(),
          kind: z.enum(['plan', 'tool', 'check']),
          tool: Nullable,
          status: z.string(),
          summary: Nullable,
          action: Nullable,
          query: Nullable,
          error: Nullable,
        }),
      ),
      approvals: z.array(
        z.object({ tool: z.string(), action: z.string(), decision: z.enum(['approve', 'deny']) }),
      ),
      requests: z.array(
        z.object({
          traceId: Nullable,
          model: Nullable,
          fallback: Nullable,
          done: Nullable,
          error: Nullable,
          ms: z.number(),
        }),
      ),
      usage: z.object({ input: z.number(), output: z.number() }).nullable(),
      calls: z.array(
        z.object({
          purpose: z.string(),
          model: z.string(),
          inputTokens: z.number(),
          outputTokens: z.number(),
          outcome: z.string(),
        }),
      ),
      run: z
        .object({
          status: z.string(),
          iterations: z.number(),
          toolCalls: z.number(),
          errorCode: Nullable,
        })
        .nullable(),
      changes: z.array(z.object({ kind: z.enum(['memory', 'knowledge_base']), text: z.string() })),
      offered: z.array(z.string()),
    }),
  ),
});

it.runIf(RESCORE !== undefined)('scores a saved run again', () => {
  const file = resolve(RESCORE ?? '');
  const name = basename(file, '.json');
  const saved = SavedReportSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const tasks = new Map(loadAgentTasks().tasks.map((task) => [task.id, task]));
  const scores = saved.results.map((result) => {
    const task = tasks.get(result.task);
    if (!task) throw new Error(`The labels have no task \`${result.task}\`.`);
    return scoreTask(task, result);
  });
  const report: AgentTasksReport = {
    dataset: TASKS_DATASET,
    tasks: saved.tasks,
    scores,
    results: saved.results,
  };
  writeReport(
    name,
    `Agent tasks: real runs, ${name.slice(-10)}`,
    agentTasksSection(report),
    report,
  );
});
