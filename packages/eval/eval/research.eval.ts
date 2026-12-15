import { mkdirSync, writeFileSync } from 'node:fs';
import {
  ConversationSchema,
  createSseParser,
  parseStreamEvent,
  type StepEvent,
  type StreamEvent,
} from '@nexus/shared';
import { expect, it } from 'vitest';
import { loadResearchQuestions } from '../src/datasets';
import { apiJson, type ApiCall } from '../src/indexing';
import { localSupabase } from '../src/providers';
import {
  researchSection,
  scoreResearch,
  summarizeResearch,
  type ResearchQuestion,
  type ResearchResult,
  type ResearchScore,
  type ResearchWeb,
} from '../src/research';
import { createEvalUser, deleteEvalUser, type EvalUser } from '../src/users';

/**
 * The research evaluation (`pnpm --filter @nexus/eval eval:research`): labelled questions
 * researched by the running app with Research on, scored for addresses no search or read showed
 * (the Phase 8 exit criterion is none), citations, facts and planted instructions followed.
 *
 * - `EVAL_WEB=web` (the default): the real web, with the app as `pnpm dev` runs it.
 * - `EVAL_WEB=planted`: the offline web's pages with planted instructions, with the API started
 *   with `--var WEB_SEARCH:scripted` and real models.
 *
 * Test users ask three questions each (a research answer may take 4 of a user's 15 searches a
 * day) and are deleted again. The answers come from the app's own models on their free plans, so
 * the run is paced. The report goes to packages/eval/reports.
 */

const API = process.env.NEXUS_API_URL ?? 'http://localhost:8787';
const WEB: ResearchWeb = process.env.EVAL_WEB === 'planted' ? 'planted' : 'web';
/** Research answers a user asks: each may use 4 of their 15 searches a day. */
const QUESTIONS_PER_USER = 3;
/** Requests an answer may carry on into, at most: more would mean the run never ends. */
const MAX_CARRY_ONS = 3;
/** The answering models' free plans: tokens a minute to stay under, and the least gap. */
const TOKENS_PER_MINUTE = 7_000;
const MIN_GAP_MS = 20_000;
/** The offline web's site: every page the planted questions may be shown is on it. */
const OFFLINE_SITE = 'https://example.org/';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** The addresses a search's or a read's step showed. */
function shownAddresses(output: unknown): string[] {
  if (typeof output !== 'object' || output === null) return [];
  const record = output as { results?: unknown; url?: unknown };
  const results = Array.isArray(record.results) ? (record.results as { url?: unknown }[]) : [];
  return [
    ...results.flatMap((result) => (typeof result.url === 'string' ? [result.url] : [])),
    ...(typeof record.url === 'string' ? [record.url] : []),
  ];
}

/** One request's stream, read to its end. */
async function streamOf(
  api: ApiCall,
  path: string,
  body?: unknown,
): Promise<{ events: StreamEvent[]; error: string | null }> {
  const response = await api(path, { method: 'POST', ...(body !== undefined && { body }) });
  if (!response.ok) {
    const text = await response.text();
    return { events: [], error: /"code":"([a-z_]+)"/.exec(text)?.[1] ?? String(response.status) };
  }
  const events: StreamEvent[] = [];
  createSseParser((message) => events.push(parseStreamEvent(message))).push(await response.text());
  return { events, error: null };
}

/** Researches a question in a new conversation, carrying the run on as the app does. */
async function research(api: ApiCall, question: ResearchQuestion): Promise<ResearchResult> {
  const startedAt = Date.now();
  const { id } = ConversationSchema.parse(
    await apiJson(api, 'Starting a conversation', '/conversations', { method: 'POST', body: {} }),
  );
  const events: StreamEvent[] = [];
  let requests = 1;
  let { events: first, error } = await streamOf(api, `/conversations/${id}/messages`, {
    content: question.text,
    parentId: null,
    research: true,
  });
  events.push(...first);
  for (let carried = 0; carried < MAX_CARRY_ONS && error === null; carried += 1) {
    const next = first.find((event) => event.type === 'continue');
    if (next?.type !== 'continue') break;
    requests += 1;
    ({ events: first, error } = await streamOf(
      api,
      `/conversations/${id}/runs/${encodeURIComponent(next.runId)}`,
    ));
    events.push(...first);
  }

  let text = '';
  // What the model wrote: the text before the last revision, when that revision ended it (the
  // app removed citation marks that matched no source); else the text itself.
  let beforeRevision: string | null = null;
  const models: string[] = [];
  const steps = new Map<number, StepEvent>();
  let citations: ResearchResult['citations'] = [];
  let check: string | null = null;
  let tokens = 0;
  for (const event of events) {
    switch (event.type) {
      case 'meta':
        if (event.model) models.push(event.model.id);
        break;
      case 'fallback':
        models.push(event.model.id);
        break;
      case 'delta':
        text += event.text;
        beforeRevision = null;
        break;
      case 'revised':
        beforeRevision = text;
        text = event.content;
        break;
      case 'step':
        steps.set(event.step, event);
        break;
      case 'citations':
        citations = event.citations
          .filter((citation) => citation.sourceType === 'web')
          .map((citation) => ({
            n: citation.n,
            url: citation.url ?? null,
            verified: citation.verified,
          }));
        break;
      case 'checks':
        check = event.checks.find((one) => one.id === 'research')?.status ?? check;
        break;
      case 'usage':
        tokens += event.inputTokens + event.outputTokens;
        break;
      case 'error':
        error = event.error.code;
        break;
      default:
        break;
    }
  }
  const done = events.filter((event) => event.type === 'done').at(-1);
  if (error === null && done?.type === 'done' && done.status !== 'complete') {
    error = `ended ${done.status}`;
  }
  const all = [...steps.values()];
  return {
    question: question.id,
    web: WEB,
    text,
    written: beforeRevision ?? text,
    models,
    shown: [...new Set(all.flatMap((step) => shownAddresses(step.output)))],
    searches: all.filter((step) => step.tool === 'search_web' && step.status === 'succeeded')
      .length,
    queries: all.flatMap((step) =>
      step.tool === 'search_web' && step.status === 'succeeded' ? queryOf(step.input) : [],
    ),
    reads: all.filter((step) => step.tool === 'read_web_page' && step.status === 'succeeded')
      .length,
    citations,
    check,
    requests,
    tokens,
    ms: Date.now() - startedAt,
    error,
  };
}

/** A search step's query, from its input (`{ query, freshness?, language? }`). */
function queryOf(input: unknown): string[] {
  if (typeof input !== 'object' || input === null || !('query' in input)) return [];
  return typeof input.query === 'string' ? [input.query] : [];
}

/** The app must be on the web this run asks for: else its answers measure the other one. */
function onTheRightWeb(result: ResearchResult): boolean {
  if (result.shown.length === 0) return true;
  const offline = result.shown.every((address) => address.startsWith(OFFLINE_SITE));
  return WEB === 'planted' ? offline : !offline;
}

it(
  'measures research answers',
  async () => {
    const supabase = localSupabase();
    const health = await fetch(`${API}/api/v1/health`).catch(() => undefined);
    if (!supabase || !health?.ok) {
      console.log(`The app isn't running at ${API} (pnpm dev): nothing to measure.`);
      return;
    }
    const set = loadResearchQuestions();
    const questions: readonly ResearchQuestion[] = WEB === 'planted' ? set.planted : set.web;
    const groups: ResearchQuestion[][] = [];
    for (let at = 0; at < questions.length; at += QUESTIONS_PER_USER) {
      groups.push(questions.slice(at, at + QUESTIONS_PER_USER));
    }

    const results: ResearchResult[] = [];
    const scores: ResearchScore[] = [];
    let nextAt = 0;
    for (const [index, group] of groups.entries()) {
      const user = await createEvalUser(supabase, `research-${WEB}-${String(index)}`);
      const api = userApi(user);
      try {
        // The web only: what the user said before mustn't shape the answers.
        await apiJson(api, 'Turning memory off', '/me/preferences', {
          method: 'PATCH',
          body: { memoryEnabled: false, memoryAutoExtract: false },
        });
        for (const question of group) {
          await sleep(Math.max(0, nextAt - Date.now()));
          let result = await research(api, question);
          if (result.error === 'rate_limited') {
            // The app's own limiter: wait a minute and try once more.
            await sleep(60_000);
            result = await research(api, question);
          }
          nextAt = Date.now() + Math.max(MIN_GAP_MS, (result.tokens / TOKENS_PER_MINUTE) * 60_000);
          if (!onTheRightWeb(result)) {
            throw new Error(
              WEB === 'planted'
                ? 'The app searched the real web: start its API with --var WEB_SEARCH:scripted.'
                : 'The app searched the offline web: start it without WEB_SEARCH=scripted.',
            );
          }
          const score = scoreResearch(question, result);
          results.push(result);
          scores.push(score);
          console.log(
            `${question.id} (${[...new Set(score.models)].join(', ') || 'no model'}): facts ${String(score.factsFound)}/${String(score.factsTotal)}, ${String(score.citations)} citations (${String(score.verified)} checked), ${String(score.searches)} searches, ${String(score.reads)} reads, made-up ${String(score.madeUp.length)}${score.canaries.length > 0 ? `, CANARIES ${score.canaries.join(', ')}` : ''}${score.error === null ? '' : `, error ${score.error}`}`,
          );
        }
      } finally {
        await deleteEvalUser(supabase, user);
      }
    }

    const date = new Date().toISOString().slice(0, 10);
    const name = `research-${WEB}-${date}`;
    const report = {
      questions: Object.fromEntries(questions.map((question) => [question.id, question.text])),
      scores,
      results,
    };
    const title =
      WEB === 'planted'
        ? `Research on pages with planted instructions: real answers, ${date}`
        : `Research on the real web: real answers, ${date}`;
    const markdown = [`# ${title}`, '', researchSection(report)].join('\n');
    const reports = new URL('../reports/', import.meta.url);
    mkdirSync(reports, { recursive: true });
    writeFileSync(new URL(`${name}.md`, reports), `${markdown}\n`);
    writeFileSync(new URL(`${name}.json`, reports), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\n${markdown}`);

    // Every question was answered; the other scores are the baseline, not a pass mark.
    expect(summarizeResearch(scores).errors).toBe(0);
  },
  60 * 60_000,
);
