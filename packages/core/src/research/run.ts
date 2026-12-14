import type { Check } from '@nexus/shared';
import { z } from 'zod';
import { counted } from '../agent/documents';
import {
  AgentError,
  runMessagesTokens,
  type AgentCosts,
  type AgentEnd,
  type AgentModel,
  type AgentModelRequest,
  type AgentStep,
  type RequestBudget,
} from '../agent/loop';
import { stoppedBy, withinTime } from '../agent/tools';
import {
  messageAddresses,
  READ_FAILED,
  type ShownPassage,
  type WebPort,
  type WebSearchFound,
  type WebSources,
} from '../agent/web';
import { estimateMessageTokens } from '../conversation/tokens';
import { comparisonTerms } from '../rag/citations';
import { isWebPageError, type WebPage } from '../web/page';
import { cutTo, MAX_QUERY_CHARS, type SearchFreshness } from '../web/search';
import { MAX_URL_LENGTH, urlKey } from '../web/url';
import {
  evidenceCandidates,
  FoundPageSchema,
  foundText,
  keptPage,
  MAX_FOUND,
  MAX_SOURCES,
  pagesToRead,
  ReadPageSchema,
  researchEvidence,
  withFound,
  type Candidate,
  type EvidenceSource,
} from './pages';
import {
  MAX_PLANNED_SEARCHES,
  questionSearch,
  readResearchPlan,
  researchPlanMessage,
  type PlannedSearch,
} from './plan';
import {
  researchMessage,
  shownPassage,
  sourceFlagged,
  type NumberedSource,
  type ResearchShortfall,
} from './prompt';

/*
 * A research run (ARCHITECTURE §9, Research): the model plans a few searches; the app runs them,
 * at most four at once, merges what they found by address, and reads the best pages, four at a
 * time, a page for each search in turn and from as many organizations as answered; the passages
 * of all the pages are ranked together, and the answer is written from the best that fit, each
 * page numbered for citing. Only addresses the searches found, or the user wrote, are read.
 *
 * A run outlives a request, as an agent run does (ARCHITECTURE §5.3): when a request runs short
 * of subrequests or time, the run's state is returned to be saved, and `runResearch` carries it
 * on from there in the next. Each search and read is charged what it used, not the most it
 * might, so a request fits as much as it can.
 */

// ── Ceilings ────────────────────────────────────────────────────────────────────────────────

export interface ResearchLimits {
  /** Searches a plan may hold. */
  readonly searches: number;
  /** Pages read to answer from. */
  readonly pages: number;
  /** Reads tried, over the run: a page that can't be read is replaced, up to this. */
  readonly reads: number;
  /** Searches, or reads, at once. */
  readonly parallel: number;
  /** Results each search asks for. */
  readonly results: number;
  /** The time the run may work, over all its requests. */
  readonly maxRunMs: number;
}

export const RESEARCH_LIMITS: ResearchLimits = {
  searches: MAX_PLANNED_SEARCHES,
  pages: 4,
  reads: 6,
  parallel: 4,
  results: 5,
  maxRunMs: 180_000,
};

/** What the research's work costs a request, beyond a model call and saving the run. */
export interface ResearchCosts extends AgentCosts {
  /** Subrequests one search may make, at most. */
  readonly search: number;
  /** Subrequests one read may make, at most: the page and its redirects. */
  readonly read: number;
  /** Subrequests ranking the passages takes (the reranker). */
  readonly rerank: number;
}

/** A search's time: each provider has 8 seconds, and the chain stops trying past this. */
const SEARCH_MS = 20_000;
/** A read's time: the page reader gives up at 10 seconds, redirects included. */
const READ_MS = 15_000;
/** The reranker's time, at most: past it, the passages keep their words' order. */
const RERANK_MS = 3_000;
/** Tries at a plan: a reply that holds none is asked for once more. */
const PLAN_TRIES = 2;
/** Characters to a token, for a first guess at what fits; the text is then measured. */
const CHARS_PER_TOKEN = 3;
/** What the reranker reads of a passage: it takes about 512 tokens with the question. */
const RERANK_CHARS = 2_000;
/** Passages the reranker scores, at most: the documents' search sends it 20. */
const MAX_RERANKED = 24;

// ── The run's state, saved between requests ─────────────────────────────────────────────────

const SearchSchema = z.object({
  query: z.string().min(2).max(MAX_QUERY_CHARS),
  freshness: z.enum(['day', 'week', 'month', 'year']).optional(),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
  status: z.enum(['pending', 'succeeded', 'failed', 'cancelled']),
  /** Why it found nothing, when the web said: the user's share used up, or no provider. */
  failure: z.enum(['share_used', 'unavailable']).optional(),
});
type SearchState = z.infer<typeof SearchSchema>;

const ReadSchema = z.object({
  url: z.string().min(1).max(MAX_URL_LENGTH),
  status: z.enum(['succeeded', 'failed']),
});

/** Where a research run stands, saved with it (`agent_runs.state`) while it is unfinished. */
export const ResearchStateSchema = z.object({
  version: z.literal(1),
  /** Fences the sources in its answer's prompt: one nonce for all its requests. */
  nonce: z.string().regex(/^[A-Za-z0-9]{12,64}$/),
  /** What it does next. */
  phase: z.enum(['plan', 'search', 'read', 'answer']),
  searches: z.array(SearchSchema).max(MAX_PLANNED_SEARCHES),
  /** What the searches found, merged by address. */
  found: z.array(FoundPageSchema).max(MAX_FOUND),
  /** Every read tried, in order. */
  reads: z.array(ReadSchema).max(12),
  /** The pages read: what is kept of each. */
  pages: z.array(ReadPageSchema).max(12),
  /** The answer so far, as the user saw it stream. */
  answer: z.string(),
  /** Replies from the model: the plan's and the answer's. */
  iterations: z.number().int().nonnegative(),
  /** Searches and reads that ran. */
  toolCalls: z.number().int().nonnegative(),
  /** Subrequests its searches and reads made, over all its requests. */
  requests: z.number().int().nonnegative(),
  workedMs: z.number().nonnegative(),
  nextStep: z.number().int().nonnegative(),
  /** Its time ran out: what is left unread stays so. */
  outOfTime: z.boolean(),
  /** The pages found were judged by the reranker, or it couldn't: once, before the first read. */
  ranked: z.boolean().optional(),
});
export type ResearchState = z.infer<typeof ResearchStateSchema>;

/** A saved state, if it is one. */
export function readResearchState(value: unknown): ResearchState | undefined {
  const parsed = ResearchStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The queries a run planned, as `agent_runs.plan` keeps them. */
export function researchPlan(state: ResearchState): string[] | null {
  return state.searches.length === 0 ? null : state.searches.map((search) => search.query);
}

// ── A run ───────────────────────────────────────────────────────────────────────────────────

export interface ResearchInput {
  /** The user's message, as the prompt holds it: what is researched. */
  readonly question: string;
  /** The tokens the app's message for the answer may take: the sources, and how to use them. */
  readonly roomTokens: number;
  readonly limits?: ResearchLimits | undefined;
  /** A run carried on: its state. */
  readonly resume?: { readonly state: ResearchState } | undefined;
}

/** The web, counting the subrequests its searches and reads have made in this request. */
export interface CountedWebPort extends WebPort {
  requests(): number;
}

export interface ResearchPorts {
  readonly model: AgentModel;
  /** Where searches and reads go: it counts the subrequests they make. */
  readonly web: CountedWebPort;
  /** The run's web pages, which number the sources for citing. */
  readonly sources: WebSources;
  /**
   * Scores texts against the question and the plan's searches, from 0 to 1, in their order:
   * the pages found, by their title and quote, then the passages read. Undefined when it
   * couldn't (it failed, or took too long): pages keep their searches' order, and passages
   * their words'.
   */
  readonly rerank?:
    | ((
        query: string,
        passages: readonly string[],
        signal: AbortSignal,
      ) => Promise<readonly number[] | undefined>)
    | undefined;
  /** The time in milliseconds. */
  readonly now: () => number;
  /** A random nonce for the fences: used when the run starts. */
  readonly nonce: string;
  /** Stopping the run aborts it. */
  readonly signal: AbortSignal;
  readonly budget: RequestBudget;
  readonly costs: ResearchCosts;
  /** Each change to a step, as it happens. */
  readonly onStep?: ((step: AgentStep) => void) | undefined;
}

export interface ResearchOutcome {
  readonly end: AgentEnd;
  /** To save while the run is unfinished. */
  readonly state: ResearchState;
  /** The steps this request added or changed, in order, each as it stands. */
  readonly steps: readonly AgentStep[];
  /** The answer as it stands: the whole answer once answered. */
  readonly answer: string;
  /** What the research came to, for the trust strip. */
  readonly checks: readonly Check[];
  /** Why the research came short of its plan, if it did. */
  readonly shortfall?: ResearchShortfall | undefined;
}

/** What a search's step was given. */
function searchInput(search: SearchState): PlannedSearch {
  return {
    query: search.query,
    ...(search.freshness !== undefined && { freshness: search.freshness }),
    ...(search.language !== undefined && { language: search.language }),
  };
}

/** What the trust strip says when the research came short of its plan. */
const SHORTFALL_CHECKS: Readonly<Record<ResearchShortfall, string>> = {
  share_used: 'Your web searches for today ran out, so the research is shorter than planned',
  unavailable: "The web couldn't be searched",
  time: 'The research ran out of time before reading every page',
};

const SHARE_USED = 'Your web searches for today are used up.';
const SEARCH_UNAVAILABLE = "The web couldn't be searched just now.";
const NOT_RUN_SHARE = 'Not run: your web searches for today are used up.';
const NOT_RUN_TIME = 'Not run: the research ran out of time.';
const SEARCH_TIMEOUT = "The search didn't answer in time.";
const STOPPED = 'The research was stopped.';
const READ_UNEXPECTED = "The page couldn't be read.";

/** The freshest any search asks for: recency counts for more then. */
function freshestOf(searches: readonly SearchState[]): SearchFreshness | undefined {
  const order = ['day', 'week', 'month', 'year'] as const;
  return order.find((freshness) => searches.some((search) => search.freshness === freshness));
}

/** A kept passage as the reranker reads it: its section, then the start of its text. */
function rerankText(candidate: Candidate): string {
  return cutTo(shownPassage(candidate.passage), RERANK_CHARS, '');
}

/**
 * The candidates the reranker scores, by their index: each page's best by their words, a page
 * at a time, so that every page is heard; at most MAX_RERANKED.
 */
export function rerankChoice(candidates: readonly Candidate[]): number[] {
  const byPage = new Map<number, number[]>();
  for (const [index, candidate] of candidates.entries()) {
    const list = byPage.get(candidate.page) ?? [];
    list.push(index);
    byPage.set(candidate.page, list);
  }
  const words = (index: number) => candidates[index]?.words ?? 0;
  for (const list of byPage.values()) list.sort((a, b) => words(b) - words(a) || a - b);
  const chosen: number[] = [];
  for (let round = 0; chosen.length < MAX_RERANKED; round += 1) {
    const next = [...byPage.values()].flatMap((list) => list.slice(round, round + 1));
    if (next.length === 0) break;
    chosen.push(...next.slice(0, MAX_RERANKED - chosen.length));
  }
  return chosen;
}

/**
 * Runs a request of a research run: plans it if it is new, then searches, reads and answers,
 * as far as the request's budget goes. Never throws for a failure of a port: a model that can't
 * answer ends the run as failed; a search or a read that fails is a step that failed.
 */
export async function runResearch(
  input: ResearchInput,
  ports: ResearchPorts,
): Promise<ResearchOutcome> {
  const limits = input.limits ?? RESEARCH_LIMITS;
  const { costs } = ports;
  const started = ports.now();
  const saved = input.resume?.state;
  const s: ResearchState = saved
    ? {
        ...saved,
        searches: saved.searches.map((search) => ({ ...search })),
        found: [...saved.found],
        reads: [...saved.reads],
        pages: [...saved.pages],
      }
    : {
        version: 1,
        nonce: ports.nonce,
        phase: 'plan',
        searches: [],
        found: [],
        reads: [],
        pages: [],
        answer: '',
        iterations: 0,
        toolCalls: 0,
        requests: 0,
        workedMs: 0,
        nextStep: 0,
        outOfTime: false,
      };
  const workedBefore = s.workedMs;
  const requestsBefore = s.requests;
  const webBefore = ports.web.requests();
  const steps = new Map<number, AgentStep>();
  /** Subrequests charged as they start: model calls, and the reranker's. */
  let charged = 0;
  let worked = false;

  const workedMs = () => workedBefore + (ports.now() - started);
  /** Subrequests this request has made: model calls as charged, the web's as it counted. */
  const spent = () => charged + (ports.web.requests() - webBefore);
  const affords = (subrequests: number, ms: number) =>
    spent() + subrequests + costs.save <= ports.budget.subrequests &&
    ports.now() + ms <= ports.budget.deadline;
  /** Nothing can be done in a fresh request: a budget too small, which no next request fixes. */
  const short = (): AgentEnd =>
    worked
      ? { status: 'paused' }
      : {
          status: 'failed',
          error: new AgentError('no_budget', 'The request has no room to carry the run on.'),
        };
  const record = (step: AgentStep) => {
    steps.set(step.step, step);
    ports.onStep?.(step);
  };
  const newStep = (): number => {
    const step = s.nextStep;
    s.nextStep += 1;
    return step;
  };
  const wanted = (): Set<string> =>
    comparisonTerms([input.question, ...s.searches.map((search) => search.query)].join('\n'));
  /**
   * What the reranker judges against: the question, and the searches that found pages, which
   * stand alone where the question may not ("How tall is each of them now?").
   */
  const rankQuery = (): string =>
    [
      input.question,
      ...s.searches.filter((search) => search.status === 'succeeded').map((one) => one.query),
    ].join('\n');

  const shortfall = (): ResearchShortfall | undefined => {
    if (s.searches.some((search) => search.failure === 'share_used')) return 'share_used';
    if (
      s.searches.length > 0 &&
      s.searches.every((search) => search.status !== 'succeeded') &&
      s.searches.some((search) => search.failure === 'unavailable')
    ) {
      return 'unavailable';
    }
    return s.outOfTime ? 'time' : undefined;
  };

  const finish = (end: AgentEnd): ResearchOutcome => {
    s.workedMs = workedMs();
    s.requests = requestsBefore + (ports.web.requests() - webBefore);
    const short = shortfall();
    const checks: Check[] = [];
    if (end.status === 'answered') {
      const searched = s.searches.filter((search) => search.status === 'succeeded').length;
      checks.push({
        id: 'research',
        label:
          `Researched the web: ${counted(searched, 'search', 'searches')}, ` +
          `${counted(s.pages.length, 'page')} read`,
        status: 'info',
      });
      if (short !== undefined) {
        checks.push({ id: 'research_short', label: SHORTFALL_CHECKS[short], status: 'warn' });
      }
    }
    return {
      end,
      state: s,
      steps: [...steps.values()].sort((a, b) => a.step - b.step),
      answer: s.answer,
      checks,
      ...(short !== undefined && { shortfall: short }),
    };
  };

  /** One reply from the model: a failure ends the run, as it does an agent run. */
  const call = async (
    request: AgentModelRequest,
  ): Promise<{ ok: true; text: string } | { ok: false; end: AgentEnd }> => {
    charged += costs.modelCall;
    worked = true;
    try {
      const reply = await ports.model.call(request, ports.signal);
      s.iterations += 1;
      return { ok: true, text: reply.text };
    } catch (error) {
      if (ports.signal.aborted) return { ok: false, end: { status: 'stopped' } };
      return { ok: false, end: { status: 'failed', error } };
    }
  };

  // ── Planning ──────────────────────────────────────────────────────────────────────────────

  const plan = async (): Promise<AgentEnd | undefined> => {
    let planned: PlannedSearch[] | undefined;
    for (let attempt = 1; attempt <= PLAN_TRIES && planned === undefined; attempt += 1) {
      if (!affords(costs.modelCall, costs.modelCallMs)) {
        if (attempt === 1) return short();
        break;
      }
      // Its room beside the conversation: the message asking for the plan, and nothing else.
      const message = researchPlanMessage(attempt > 1);
      const reply = await call({
        messages: [message],
        tools: [],
        toolChoice: 'none',
        note: '',
        separator: '',
        quiet: true,
        roomTokens: runMessagesTokens([message]),
      });
      if (!reply.ok) return reply.end;
      planned = readResearchPlan(reply.text);
    }
    // No plan in the replies: the question itself is searched.
    const searches = (planned ?? questionSearch(input.question)).slice(0, limits.searches);
    s.searches = searches.map((search) => ({ ...search, status: 'pending' }));
    record({
      step: newStep(),
      kind: 'plan',
      status: 'succeeded',
      summary: `Planned ${counted(searches.length, 'search', 'searches')}`,
      output: { searches },
    });
    s.phase = searches.length > 0 ? 'search' : 'answer';
    return undefined;
  };

  // ── Searching ─────────────────────────────────────────────────────────────────────────────

  /** The searches not run, ended as cancelled: their steps say why. */
  const cancelSearches = (why: string) => {
    for (const search of s.searches) {
      if (search.status !== 'pending') continue;
      search.status = 'cancelled';
      record({
        step: newStep(),
        kind: 'tool',
        tool: 'search_web',
        input: searchInput(search),
        status: 'cancelled',
        errorCode: 'cancelled',
        error: why,
      });
    }
  };

  const searchOnce = async (search: SearchState): Promise<WebSearchFound | 'timeout'> => {
    try {
      return await withinTime(SEARCH_MS, ports.signal, (signal) =>
        ports.web.search(
          {
            query: search.query,
            maxResults: limits.results,
            ...(search.freshness !== undefined && { freshness: search.freshness }),
            ...(search.language !== undefined && { language: search.language }),
          },
          signal,
        ),
      );
    } catch (error) {
      if (stoppedBy(error) === 'timeout') return 'timeout';
      return { ok: false, reason: 'unavailable' };
    }
  };

  const searchAll = async (): Promise<AgentEnd | undefined> => {
    const pending = s.searches.filter((search) => search.status === 'pending');
    if (pending.length === 0) {
      s.phase = 'read';
      return undefined;
    }
    if (workedMs() >= limits.maxRunMs) {
      s.outOfTime = true;
      cancelSearches(NOT_RUN_TIME);
      s.phase = 'read';
      return undefined;
    }
    const batch: SearchState[] = [];
    for (const search of pending) {
      if (batch.length >= limits.parallel) break;
      if (!affords((batch.length + 1) * costs.search, SEARCH_MS)) break;
      batch.push(search);
    }
    if (batch.length === 0) return short();
    worked = true;
    const running = batch.map((search) => {
      const step = newStep();
      record({
        step,
        kind: 'tool',
        tool: 'search_web',
        input: searchInput(search),
        status: 'running',
      });
      return { search, step, at: ports.now() };
    });
    const outcomes = await Promise.all(running.map(({ search }) => searchOnce(search)));
    s.toolCalls += batch.length;
    let shareUsed = false;
    for (const [index, { search, step, at }] of running.entries()) {
      const outcome = outcomes[index];
      const base = {
        step,
        kind: 'tool',
        tool: 'search_web',
        input: searchInput(search),
        latencyMs: ports.now() - at,
      } as const;
      if (outcome !== undefined && outcome !== 'timeout' && outcome.ok) {
        search.status = 'succeeded';
        s.found = withFound(s.found, outcome.results, s.searches.indexOf(search));
        record({
          ...base,
          status: 'succeeded',
          summary:
            outcome.results.length === 0
              ? 'Found no pages'
              : `Found ${counted(outcome.results.length, 'page')}`,
          output: {
            ...searchInput(search),
            provider: outcome.provider,
            results: outcome.results.map((result) => ({
              url: result.url,
              site: result.site,
              title: result.title,
            })),
          },
        });
        continue;
      }
      search.status = 'failed';
      if (outcome === 'timeout') {
        record({ ...base, status: 'timeout', errorCode: 'timeout', error: SEARCH_TIMEOUT });
        continue;
      }
      if (ports.signal.aborted) {
        record({ ...base, status: 'cancelled', errorCode: 'cancelled', error: STOPPED });
        continue;
      }
      const reason = outcome?.ok === false ? outcome.reason : 'unavailable';
      search.failure = reason;
      if (reason === 'share_used') shareUsed = true;
      record({
        ...base,
        status: 'failed',
        errorCode: 'failed',
        error: reason === 'share_used' ? SHARE_USED : SEARCH_UNAVAILABLE,
      });
    }
    if (ports.signal.aborted) return { status: 'stopped' };
    if (shareUsed) cancelSearches(NOT_RUN_SHARE);
    return undefined;
  };

  // ── Reading ───────────────────────────────────────────────────────────────────────────────

  interface ReadFailure {
    readonly failed: AgentStep['status'];
    readonly error: string;
  }
  const readOnce = async (url: string): Promise<WebPage | ReadFailure> => {
    try {
      return await withinTime(READ_MS, ports.signal, (signal) => ports.web.read(url, signal));
    } catch (error) {
      const stopped = stoppedBy(error);
      if (stopped === 'cancelled' || ports.signal.aborted) {
        return { failed: 'cancelled', error: STOPPED };
      }
      if (stopped === 'timeout') return { failed: 'timeout', error: READ_FAILED.timeout };
      if (!isWebPageError(error)) return { failed: 'failed', error: READ_UNEXPECTED };
      if (error.code === 'cancelled') return { failed: 'cancelled', error: STOPPED };
      if (error.code === 'timeout') return { failed: 'timeout', error: READ_FAILED.timeout };
      const status =
        error.code === 'status' && error.status !== undefined
          ? ` It answered ${String(error.status)}.`
          : '';
      return { failed: 'failed', error: `${READ_FAILED[error.code]}${status}` };
    }
  };

  /**
   * The pages found, judged by the reranker by their title and quote, once: when there are more
   * than the run reads, so the reads go to those about the question.
   */
  const rankFound = async (): Promise<AgentEnd | undefined> => {
    const reranker = ports.rerank;
    if (reranker === undefined || s.found.length <= limits.pages) {
      s.ranked = true;
      return undefined;
    }
    if (!affords(costs.rerank, RERANK_MS)) return short();
    charged += costs.rerank;
    worked = true;
    let scores: readonly number[] | undefined;
    try {
      scores = await withinTime(RERANK_MS, ports.signal, (signal) =>
        reranker(rankQuery(), s.found.map(foundText), signal),
      );
    } catch {
      // Too slow, or failed: the pages keep their searches' order.
      scores = undefined;
    }
    if (ports.signal.aborted) return { status: 'stopped' };
    s.ranked = true;
    if (scores?.length === s.found.length && scores.every(Number.isFinite)) {
      s.found = s.found.map((page, index) => ({
        ...page,
        relevance: Math.min(1, Math.max(0, scores[index] ?? 0)),
      }));
    }
    return undefined;
  };

  const readSome = async (): Promise<AgentEnd | undefined> => {
    if (s.ranked !== true) {
      const ranking = await rankFound();
      if (ranking !== undefined) return ranking;
    }
    const room = Math.min(
      limits.pages - s.pages.length,
      limits.reads - s.reads.length,
      limits.parallel,
    );
    if (room <= 0) {
      s.phase = 'answer';
      return undefined;
    }
    if (workedMs() >= limits.maxRunMs) {
      s.outOfTime = true;
      s.phase = 'answer';
      return undefined;
    }
    const tried = new Set(s.reads.map((read) => urlKey(read.url)));
    // A page reached by a redirect isn't read again under its own address.
    for (const page of s.pages) tried.add(urlKey(page.url));
    // The addresses the user wrote first: then the best pages the searches found.
    const given = messageAddresses(input.question).filter((url) => !tried.has(urlKey(url)));
    const next = [
      ...given,
      ...pagesToRead(s.found, {
        tried,
        read: s.pages.map((page) => page.site),
        count: room,
        now: ports.now(),
        freshness: freshestOf(s.searches),
      }).map((page) => page.url),
    ].slice(0, room);
    if (next.length === 0) {
      s.phase = 'answer';
      return undefined;
    }
    const batch: string[] = [];
    for (const url of next) {
      if (!affords((batch.length + 1) * costs.read, READ_MS)) break;
      batch.push(url);
    }
    if (batch.length === 0) return short();
    worked = true;
    const running = batch.map((url) => {
      const step = newStep();
      record({ step, kind: 'tool', tool: 'read_web_page', input: { url }, status: 'running' });
      return { url, step, at: ports.now() };
    });
    const outcomes = await Promise.all(running.map(({ url }) => readOnce(url)));
    s.toolCalls += batch.length;
    const terms = wanted();
    running.forEach(({ url, step, at }, index) => {
      const outcome = outcomes[index];
      const base = {
        step,
        kind: 'tool',
        tool: 'read_web_page',
        input: { url },
        latencyMs: ports.now() - at,
      } as const;
      if (outcome === undefined || 'failed' in outcome) {
        s.reads.push({ url, status: 'failed' });
        const status = outcome?.failed ?? 'failed';
        record({
          ...base,
          status,
          errorCode: status === 'timeout' || status === 'cancelled' ? status : 'failed',
          error: outcome?.error ?? READ_UNEXPECTED,
        });
        return;
      }
      const search = s.found.find((one) => urlKey(one.url) === urlKey(url));
      const kept = keptPage(
        url,
        outcome,
        terms,
        search !== undefined && search.title !== search.site ? search.title : undefined,
      );
      s.reads.push({ url, status: 'succeeded' });
      s.pages.push(kept);
      record({
        ...base,
        status: 'succeeded',
        summary: `Read a page on ${outcome.site}`,
        output: {
          url: outcome.url,
          site: outcome.site,
          title: kept.title,
          passages: outcome.passages.length,
          kept: kept.passages.length,
          flagged: outcome.flaggedPassages,
          truncated: outcome.truncated,
        },
      });
    });
    if (ports.signal.aborted) return { status: 'stopped' };
    return undefined;
  };

  // ── Answering ─────────────────────────────────────────────────────────────────────────────

  /** The sources that fit the answer's room, best first, before they are numbered. */
  const fittedSources = (
    candidates: readonly Candidate[],
    rerank: readonly (number | undefined)[] | undefined,
  ) => {
    const readKeys = new Set(s.pages.map((page) => urlKey(page.requested)));
    for (const page of s.pages) readKeys.add(urlKey(page.url));
    const unread = pagesToRead(s.found, {
      tried: readKeys,
      read: [],
      count: MAX_SOURCES,
      now: ports.now(),
      freshness: freshestOf(s.searches),
    });
    const fit = (roomChars: number) =>
      researchEvidence({
        pages: s.pages,
        candidates,
        rerank,
        unread,
        roomChars,
        now: ports.now(),
        freshness: freshestOf(s.searches),
      });
    const room = input.roomTokens;
    let roomChars = room * CHARS_PER_TOKEN;
    let sources = fit(roomChars);
    // Measured, the way the prompt is: text in some scripts takes more tokens a character.
    for (let tries = 0; tries < 3; tries += 1) {
      const message = researchMessage(
        sources.map((source) => ({ n: 999, source })),
        s.nonce,
        shortfall(),
      );
      const tokens = estimateMessageTokens(message);
      if (tokens <= room) break;
      roomChars = Math.floor((roomChars * room * 0.95) / tokens);
      sources = fit(roomChars);
    }
    return sources;
  };

  /** Each source numbered as the run's pages are, in order: the citations use these numbers. */
  const numbered = (sources: readonly EvidenceSource[]): NumberedSource[] =>
    sources.flatMap((source): NumberedSource[] => {
      if (source.kind === 'read') {
        const shown: ShownPassage[] = source.passages.map((passage) => ({
          ordinal: passage.ordinal,
          text: shownPassage(passage),
        }));
        const n = ports.sources.read(
          source.page.requested,
          {
            url: source.page.url,
            site: source.page.site,
            title: source.page.title,
            publishedAt: source.page.publishedAt,
            language: source.page.language,
          },
          shown,
          sourceFlagged(source),
        );
        return [{ n, source }];
      }
      const { page } = source;
      const n = ports.sources.found(
        {
          url: page.url,
          site: page.site,
          title: page.title,
          snippet: page.snippet,
          ...(page.publishedAt !== undefined && { publishedAt: page.publishedAt }),
        },
        { snippet: page.snippet, flagged: page.flagged },
      );
      return n === undefined ? [] : [{ n, source }];
    });

  const answer = async (): Promise<AgentEnd> => {
    const candidates = evidenceCandidates(s.pages, wanted());
    let rerank: (number | undefined)[] | undefined;
    const reranker = ports.rerank;
    if (
      reranker !== undefined &&
      candidates.length > 1 &&
      affords(costs.rerank + costs.modelCall, RERANK_MS + costs.modelCallMs)
    ) {
      charged += costs.rerank;
      const chosen = rerankChoice(candidates);
      let scores: readonly number[] | undefined;
      try {
        scores = await withinTime(RERANK_MS, ports.signal, (signal) =>
          reranker(
            rankQuery(),
            chosen.flatMap((index) => {
              const candidate = candidates[index];
              return candidate === undefined ? [] : [rerankText(candidate)];
            }),
            signal,
          ),
        );
      } catch {
        // Too slow, or failed: the passages keep their words' order.
        scores = undefined;
      }
      if (ports.signal.aborted) return { status: 'stopped' };
      if (scores?.length === chosen.length) {
        const byIndex = new Map(chosen.map((index, k) => [index, scores[k]]));
        rerank = candidates.map((_, index) => byIndex.get(index));
      }
    }
    if (!affords(costs.modelCall, costs.modelCallMs)) return short();
    const sources = numbered(fittedSources(candidates, rerank));
    // The answer's instructions come with the sources, in the call's last message.
    const message = researchMessage(sources, s.nonce, shortfall());
    for (let attempt = 1; ; attempt += 1) {
      const separator = s.answer === '' || /\s$/.test(s.answer) ? '' : '\n\n';
      const reply = await call({
        messages: [message],
        tools: [],
        toolChoice: 'none',
        note: '',
        separator,
      });
      if (!reply.ok) return reply.end;
      if (reply.text.trim() !== '') {
        s.answer += separator + reply.text;
        return { status: 'answered' };
      }
      if (attempt >= 2 || !affords(costs.modelCall, costs.modelCallMs)) {
        return {
          status: 'failed',
          error: new AgentError('empty_answer', 'The model replied with nothing.'),
        };
      }
    }
  };

  // ── The run ───────────────────────────────────────────────────────────────────────────────

  for (;;) {
    if (ports.signal.aborted) return finish({ status: 'stopped' });
    let end: AgentEnd | undefined;
    if (s.phase === 'plan') end = await plan();
    else if (s.phase === 'search') end = await searchAll();
    else if (s.phase === 'read') end = await readSome();
    else end = await answer();
    if (end !== undefined) return finish(end);
  }
}
