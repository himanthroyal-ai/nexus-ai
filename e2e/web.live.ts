import { ConversationSchema, MessageListSchema } from '@nexus/shared';
import { expect as baseExpect, test } from './fixtures';
import { answerText, only, postStream, type Arrival } from './support/stream';
import { asUser, type TestUser } from './support/supabase';

/*
 * Web answers, live (`pnpm e2e:live`, see playwright.live.config.ts): a real model searching the
 * real web, with Web on through NEXUS's tools, and with Research on through its research run.
 * Without Tavily, Exa or Firecrawl keys the search goes to Wikipedia, which needs none. Two
 * questions. With Web on: a search, a page read or two, the answer and a title, about four to six
 * free model requests. With Research on: the plan, two to four searches, up to four pages read,
 * the answer and a title, about three model requests. Each takes a few Wikipedia requests. An
 * answer that needs more room than one request has carries on in the next, as the app does.
 */

/** A real model takes a few seconds for each request, and the web takes some more. */
const expect = baseExpect.configure({ timeout: 90_000 });

/** Requests an answer may carry on into, at most: more would mean the run never ends. */
const MAX_CARRY_ONS = 3;

/**
 * Two sentences with no space between them: how a model's notes glued to its answer look. Before
 * the Workers AI adapter left gpt-oss's preambles out (hidePreambles), this check saw "…So answer
 * with 1913 citing [1].Canberra was…".
 */
const GLUED = /[a-z0-9\])][.?!][A-Z][a-z]/;

/**
 * Sends a message and reads its answer to the end, as the app does: a request that has done
 * what it may ends with `continue`, and the client opens the next one at once. Each request's
 * events, in order.
 */
async function answerOf(
  origin: string,
  member: TestUser,
  id: string,
  body: unknown,
): Promise<Arrival[][]> {
  const requests = [await postStream(origin, member, `/api/v1/conversations/${id}/messages`, body)];
  for (let carried = 0; carried < MAX_CARRY_ONS; carried += 1) {
    const [next] = only(requests.at(-1) ?? [], 'continue');
    if (next === undefined) break;
    const pathname = `/api/v1/conversations/${id}/runs/${encodeURIComponent(next.runId)}`;
    requests.push(await postStream(origin, member, pathname));
  }
  return requests;
}

/** For whoever runs this by hand: what the task did, and what it cited. */
function timeline(arrivals: readonly Arrival[]): string {
  const at = (ms: number) => `${(ms / 1_000).toFixed(2)} s`;
  return arrivals
    .flatMap(({ event, at: ms }) => {
      switch (event.type) {
        case 'meta':
          return [`${at(ms)} model: ${event.model?.id ?? 'none'}`];
        case 'fallback':
          return [`${at(ms)} model: ${event.model.id}, as ${event.from} was ${event.reason}`];
        case 'step': {
          const what = event.tool ?? event.kind;
          const summary = event.summary === undefined ? '' : `: ${event.summary}`;
          return [`${at(ms)} step ${String(event.step)} ${what} ${event.status}${summary}`];
        }
        case 'citations':
          return event.citations.map(
            (citation) =>
              `${at(ms)} [${String(citation.n)}] ${citation.url ?? citation.title} ` +
              `(${citation.verified === true ? 'checked' : 'unchecked'})`,
          );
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

/** The addresses a step showed the model: a search's results, or the page it read. */
function shownAddresses(output: unknown): string[] {
  if (typeof output !== 'object' || output === null) return [];
  const record = output as { results?: unknown; url?: unknown };
  const results = Array.isArray(record.results) ? (record.results as { url?: unknown }[]) : [];
  return [
    ...results.flatMap((result) => (typeof result.url === 'string' ? [result.url] : [])),
    ...(typeof record.url === 'string' ? [record.url] : []),
  ];
}

test('with Web on, an answer searches the web and cites only pages it was shown', async ({
  member,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? '').origin;
  const headers = { authorization: member.bearer };
  const created = await request.post('/api/v1/conversations', { headers, data: {} });
  expect(created.status()).toBe(201);
  const id = ConversationSchema.parse(await created.json()).id;

  const question =
    'Search the web: in which year did Canberra become the capital of Australia? Cite your source.';
  const requests = await answerOf(origin, member, id, {
    content: question,
    parentId: null,
    web: true,
  });
  const arrivals = requests.flat();
  const told = requests.map((events) => timeline(events)).join('\nCarried on in a new request.\n');
  console.log(`${question}\n${told}\n\n${answerText(arrivals)}`);

  expect(only(arrivals, 'error')).toEqual([]);
  // Each request but the last paused for the next one; the last finished the answer.
  expect(only(arrivals, 'done')).toEqual([
    ...requests.slice(1).map(() => ({ type: 'done', status: 'paused' })),
    { type: 'done', status: 'complete' },
  ]);
  // A step's last event says how it ended.
  const steps = [...new Map(only(arrivals, 'step').map((step) => [step.step, step])).values()];
  const searches = steps.filter(
    (step) => step.tool === 'search_web' && step.status === 'succeeded',
  );
  expect(searches.length).toBeGreaterThan(0);

  // Every address the answer cites is one a search or a read showed it: none made up.
  const shown = new Set(only(arrivals, 'step').flatMap((step) => shownAddresses(step.output)));
  const cited = only(arrivals, 'citations').at(-1);
  const web = cited?.citations.filter((citation) => citation.sourceType === 'web') ?? [];
  expect(web.length).toBeGreaterThan(0);
  for (const citation of web) expect(shown).toContain(citation.url);

  // The answer alone, without the model's notes to itself.
  expect(answerText(arrivals)).not.toMatch(GLUED);

  // Saved with the answer, as the app shows it after a reload.
  const listed = await request.get(`/api/v1/conversations/${id}/messages`, { headers });
  const saved = MessageListSchema.parse(await listed.json()).messages.find(
    (message) => message.role === 'assistant',
  );
  expect(saved?.citations.filter((citation) => citation.sourceType === 'web')).toEqual(web);

  // Each search counted against the user's share for the day: every one that succeeded, and
  // at most every one that ended (a call with bad arguments is refused before it counts).
  const ended = steps.filter(
    (step) => step.tool === 'search_web' && step.status !== 'running',
  ).length;
  const usage = await asUser(member, '/user_daily_usage?select=web_searches');
  expect(usage.status).toBe(200);
  const [today] = (await usage.json()) as { web_searches: number }[];
  expect(today?.web_searches).toBeGreaterThanOrEqual(searches.length);
  expect(today?.web_searches).toBeLessThanOrEqual(ended);
});

test('with Research on, an answer plans searches, reads pages and cites only those', async ({
  member,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? '').origin;
  const headers = { authorization: member.bearer };
  const created = await request.post('/api/v1/conversations', { headers, data: {} });
  expect(created.status()).toBe(201);
  const id = ConversationSchema.parse(await created.json()).id;

  const question =
    'When did Canberra become the capital of Australia, and when did Parliament first sit there?';
  const requests = await answerOf(origin, member, id, {
    content: question,
    parentId: null,
    research: true,
  });
  const arrivals = requests.flat();
  const told = requests.map((events) => timeline(events)).join('\nCarried on in a new request.\n');
  console.log(`${question}\n${told}\n\n${answerText(arrivals)}`);

  expect(only(arrivals, 'error')).toEqual([]);
  expect(only(arrivals, 'done')).toEqual([
    ...requests.slice(1).map(() => ({ type: 'done', status: 'paused' })),
    { type: 'done', status: 'complete' },
  ]);
  const steps = [...new Map(only(arrivals, 'step').map((step) => [step.step, step])).values()];
  // The plan first, then its searches, then the pages read: no tool the model called.
  expect(steps[0]).toMatchObject({ kind: 'plan', status: 'succeeded' });
  expect(steps.slice(1).every((step) => step.kind === 'tool')).toBe(true);
  const searches = steps.filter((step) => step.tool === 'search_web');
  const reads = steps.filter((step) => step.tool === 'read_web_page');
  expect(searches.filter((step) => step.status === 'succeeded').length).toBeGreaterThan(0);
  expect(reads.filter((step) => step.status === 'succeeded').length).toBeGreaterThan(0);

  // Every address the answer cites is one a search or a read showed: none made up.
  const shown = new Set(steps.flatMap((step) => shownAddresses(step.output)));
  const cited = only(arrivals, 'citations').at(-1);
  const web = cited?.citations.filter((citation) => citation.sourceType === 'web') ?? [];
  expect(web.length).toBeGreaterThan(0);
  for (const citation of web) expect(shown).toContain(citation.url);
  const checks = only(arrivals, 'checks').at(-1)?.checks ?? [];
  expect(checks.map((check) => check.id)).toContain('research');
  expect(answerText(arrivals)).not.toMatch(GLUED);
  // The plan was for the app: its JSON never reached the answer.
  expect(answerText(arrivals)).not.toContain('"searches"');

  // Each search that ran counted against the user's share for the day.
  const ran = searches.filter((step) => step.status !== 'cancelled').length;
  const usage = await asUser(member, '/user_daily_usage?select=web_searches');
  const [today] = (await usage.json()) as { web_searches: number }[];
  expect(today?.web_searches).toBe(ran);
});
