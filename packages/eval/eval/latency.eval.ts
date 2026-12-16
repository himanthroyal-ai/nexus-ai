import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import {
  ConversationPageSchema,
  ConversationSchema,
  createSseParser,
  parseStreamEvent,
} from '@nexus/shared';
import { expect, it } from 'vitest';
import {
  latencyTable,
  percentiles,
  serverTimings,
  serverWaits,
  waitsTable,
  type LatencyRow,
} from '../src/latency';
import { localSupabase } from '../src/providers';
import { createEvalUser, deleteEvalUser, type EvalUser } from '../src/users';

/**
 * The API's latency (`pnpm --filter @nexus/eval eval:latency`), timed from a client on the same
 * machine: every GET route the OpenAPI document lists, and answers streamed by the offline
 * model, through the Worker (`wrangler dev --local`) and the local Supabase stack. Start the API
 * with `--var CHAT_MODEL:scripted --var WEB_SEARCH:scripted --var WORKERS_AI:off` and point
 * NEXUS_API_URL at it. The numbers are this laptop's: the deployed Worker and database are
 * measured in Phase 11. The report goes to packages/eval/reports.
 */

const API = process.env.NEXUS_API_URL ?? 'http://localhost:8787';
/** The API's output, if it is written to a file: its own time for each request is read there. */
const SERVER_LOG = process.env.NEXUS_API_LOG;
const ROUNDS = 100;
const WARM_UP = 5;
/** Answers a person may ask for in a minute: each test user asks this many. */
const ANSWERS_PER_USER = 10;
const ANSWER_USERS = 3;
/** Routes left out: limited to a few a minute, or not a plain read. */
const SKIPPED = new Set(['/api/v1/me/export']);

const now = () => performance.now();

interface Timed {
  readonly ms: number;
  readonly ok: boolean;
}

async function timedGet(path: string, token: string | null, expected = 200): Promise<Timed> {
  const started = now();
  const response = await fetch(`${API}${path}`, {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });
  await response.arrayBuffer();
  return { ms: now() - started, ok: response.status === expected };
}

/** The GET routes to time, with the conversation's id where one is needed. */
async function readRoutes(conversationId: string): Promise<string[]> {
  const document = (await (await fetch(`${API}/api/v1/openapi.json`)).json()) as {
    paths: Record<string, Record<string, unknown>>;
  };
  return Object.entries(document.paths)
    .filter(([, operations]) => 'get' in operations)
    .map(([path]) => path)
    .flatMap((path) => {
      const filled = path.replace(/^\/api\/v1\/conversations\/\{id\}/u, (prefix) =>
        prefix.replace('{id}', conversationId),
      );
      if (filled.includes('{') || SKIPPED.has(filled)) return [];
      return [filled.endsWith('/search') ? `${filled}?q=kilonova` : filled];
    })
    .sort();
}

interface AnswerTiming {
  readonly headers: number;
  readonly meta: number;
  readonly firstWords: number;
  readonly done: number;
  readonly ok: boolean;
}

/** One answer from the offline model, timed to its headers, first events and end. */
async function timedAnswer(user: EvalUser, content: string): Promise<AnswerTiming> {
  const headers = { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' };
  const created = await fetch(`${API}/api/v1/conversations`, {
    method: 'POST',
    headers,
    body: '{}',
  });
  const { id } = ConversationSchema.parse(await created.json());
  const started = now();
  const response = await fetch(`${API}/api/v1/conversations/${id}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ content, parentId: null }),
  });
  const headersAt = now() - started;
  const seen = new Map<string, number>();
  const parser = createSseParser((message) => {
    const event = parseStreamEvent(message);
    if (!seen.has(event.type)) seen.set(event.type, now() - started);
  });
  const decoder = new TextDecoder();
  if (response.body) {
    for await (const piece of response.body as AsyncIterable<Uint8Array>) {
      parser.push(decoder.decode(piece, { stream: true }));
    }
  }
  return {
    headers: headersAt,
    meta: seen.get('meta') ?? Number.NaN,
    firstWords: seen.get('delta') ?? Number.NaN,
    done: seen.get('done') ?? Number.NaN,
    ok: response.status === 200 && seen.has('done') && !seen.has('error'),
  };
}

function row(label: string, timings: readonly Timed[]): LatencyRow {
  return {
    label,
    timings: percentiles(timings.map((timing) => timing.ms)),
    failures: timings.filter((timing) => !timing.ok).length,
  };
}

it('measures the API latency', async () => {
  const supabase = localSupabase();
  if (!supabase) {
    console.log('No local Supabase keys (apps/api/.dev.vars): nothing to measure.');
    return;
  }
  const health = await fetch(`${API}/api/v1/health`).catch(() => undefined);
  if (!health?.ok) {
    console.log(`No API at ${API}: start it first (see the file's comment).`);
    return;
  }

  const logStart = SERVER_LOG === undefined ? 0 : statSync(SERVER_LOG).size;
  const users: EvalUser[] = [];
  try {
    for (let index = 0; index < ANSWER_USERS; index += 1) {
      users.push(await createEvalUser(supabase, `latency${String(index)}`));
    }
    const [reader] = users;
    if (!reader) throw new Error('No user');

    // Answers first: they also give the reads a conversation with messages in it.
    const answers: AnswerTiming[] = [];
    for (const user of users) {
      for (let index = 0; index < ANSWERS_PER_USER; index += 1) {
        answers.push(await timedAnswer(user, `What is a kilonova? (${String(index)})`));
      }
    }
    const list = ConversationPageSchema.parse(
      await (
        await fetch(`${API}/api/v1/conversations`, {
          headers: { authorization: `Bearer ${reader.token}` },
        })
      ).json(),
    );
    const conversationId = list.items[0]?.id;
    if (conversationId === undefined) throw new Error('No conversation to read');

    const rows: LatencyRow[] = [];
    const time = async (label: string, path: string, token: string | null) => {
      // The admin pages refuse a person who isn't one: that refusal is what gets timed.
      const expected = path.startsWith('/api/v1/admin') ? 403 : 200;
      for (let index = 0; index < WARM_UP; index += 1) await timedGet(path, token, expected);
      const timings: Timed[] = [];
      for (let index = 0; index < ROUNDS; index += 1)
        timings.push(await timedGet(path, token, expected));
      rows.push(row(label, timings));
    };
    await time('`GET /api/v1/health` (signed out)', '/api/v1/health', null);
    for (const path of await readRoutes(conversationId)) {
      if (path === '/api/v1/health' || path === '/api/v1/openapi.json') continue;
      const label = `\`GET ${path.replace(conversationId, '{id}')}\``;
      const admin = path.startsWith('/api/v1/admin');
      await time(admin ? `${label} (not an admin: 403)` : label, path, reader.token);
    }

    const answerRows: LatencyRow[] = (
      [
        ['Answer: response headers', 'headers'],
        ['Answer: `meta` event (model chosen, turn begun)', 'meta'],
        ['Answer: first words (`delta`)', 'firstWords'],
        ['Answer: `done`', 'done'],
      ] as const
    ).map(([label, key]) => ({
      label,
      timings: percentiles(answers.map((answer) => answer[key])),
      failures: answers.filter((answer) => !answer.ok).length,
    }));

    const serverLog =
      SERVER_LOG === undefined ? '' : readFileSync(SERVER_LOG).subarray(logStart).toString('utf8');
    const serverRows = serverTimings(serverLog);
    const waitRows = serverWaits(serverLog);

    const date = new Date().toISOString().slice(0, 10);
    const reports = new URL('../reports/', import.meta.url);
    mkdirSync(reports, { recursive: true });
    const markdown = [
      `# API latency, ${date}`,
      '',
      `Timed from a client on the same laptop as the API (\`wrangler dev --local\`, the Worker and its Durable Objects in workerd) and the local Supabase stack (Docker). Each read was asked ${String(WARM_UP)} times to warm up, then ${String(ROUNDS)} times one after another, signed in as a person with ${String(ANSWERS_PER_USER)} conversations. Health touches no database or model, so its time is the local server's own: \`wrangler dev\` puts a proxy in front of workerd, and \`localhost\` and \`127.0.0.1\` measured the same. What a read adds to it is the API's work and its database calls. Deployed, the Worker runs near the person and the database in Singapore, so network time adds to every database call: Phase 11 measures that.`,
      '',
      '## Reads',
      '',
      latencyTable(rows),
      '',
      ...(serverRows.length === 0
        ? []
        : [
            "## The API's own time",
            '',
            "Each request as the Worker timed it, in whole milliseconds (`durationMs` in its `request` log line): from the request reaching the API to its response starting, database calls included, without the local server's proxy. Every request of this run, warm-ups included; for an answer, until its stream began.",
            '',
            latencyTable(serverRows),
            '',
          ]),
      ...(waitRows.length === 0
        ? []
        : [
            '## Calls each request waited on',
            '',
            "From the same lines (`dbCalls` and `objectCalls`, Phase 12): the calls each request made to the database (the Data API, Storage and Auth's admin API) and to a Durable Object (the turn runner, the model coordinator). Deployed, each database call crosses to Singapore and back, so these counts are what network time multiplies.",
            '',
            waitsTable(waitRows),
            '',
          ]),
      '## Answers',
      '',
      `${String(answers.length)} answers from the offline model (\`CHAT_MODEL=scripted\`), each in a new conversation, ${String(ANSWERS_PER_USER)} a person. The offline model waits 15 ms before each piece it writes, so "first words" holds one such wait, and \`done\` the answer's few pieces and the saving after them.`,
      '',
      latencyTable(answerRows),
      '',
    ].join('\n');
    writeFileSync(new URL(`latency-${date}.md`, reports), markdown);
    console.log(`\n${markdown}`);
    expect(rows.every((each) => each.failures === 0)).toBe(true);
    expect(answerRows.every((each) => each.failures === 0)).toBe(true);
  } finally {
    for (const user of users) await deleteEvalUser(supabase, user);
  }
});
