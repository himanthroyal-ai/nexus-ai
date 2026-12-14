import {
  modelPromptRoom,
  PAGE_LIMITS,
  researchRules,
  type ContextInput,
  type CountedWebPort,
  type ModelInfo,
  type Reranker,
  type ResearchCosts,
  type ResearchPorts,
  type WebPort,
} from '@nexus/core';
import { AGENT_COSTS } from './agent';
import type { CallLog } from './calls';
import { rerankScores } from './documents';

/*
 * A research turn's parts (ARCHITECTURE §9, Research): the room its sources take in the answer's
 * prompt, its rules, what its work costs a request, and its ports to the web and the reranker.
 * The run is core's `runResearch`, run as an agent run is (agent.ts).
 */

/** The room for the sources, at least: the best passages of two or three pages. */
export const RESEARCH_MIN_ROOM = 2_000;
/** And at most: some 24,000 characters of sources, as much as an answer uses well. */
export const RESEARCH_MAX_ROOM = 8_000;
/** The share of a model's prompt the sources may take, at most. */
const RESEARCH_SHARE = 0.75;

/**
 * The room the sources may take, the same in every prompt the run sends: three quarters of the
 * smallest prompt among the route's models, at most RESEARCH_MAX_ROOM, and never so much that
 * the turn's own prompt (at its least, `minimumPrompt`) wouldn't fit beside it in each of them.
 * The router passes over a model that can't hold RESEARCH_MIN_ROOM beside the turn's prompt.
 */
export function researchRoom(models: readonly ModelInfo[], minimumPrompt: number): number {
  let room = RESEARCH_MAX_ROOM;
  for (const model of models) {
    const prompt = modelPromptRoom(model, 'chat');
    const share = Math.floor(prompt * RESEARCH_SHARE);
    room = Math.min(room, Math.max(RESEARCH_MIN_ROOM, Math.min(share, prompt - minimumPrompt)));
  }
  return Math.max(room, RESEARCH_MIN_ROOM);
}

/** The turn's prompt with the research rules, whose fences use the run's nonce. */
export function researchInput(
  input: Omit<ContextInput, 'limits'>,
  nonce: string,
): Omit<ContextInput, 'limits'> {
  return { ...input, system: `${input.system}\n\n${researchRules(nonce)}` };
}

/**
 * Subrequests one search may make when its port doesn't say: reading the providers' state,
 * claiming it, a try at each of the four providers, and reporting the tries.
 */
const MAX_SEARCH_REQUESTS = 7;

/** What a research run's work costs a request, at most, beside an agent run's. */
export function researchCosts(web: WebPort): ResearchCosts {
  return {
    ...AGENT_COSTS,
    search: web.maxSearchRequests ?? MAX_SEARCH_REQUESTS,
    read: 1 + PAGE_LIMITS.maxRedirects,
    rerank: 1,
  };
}

/**
 * The web as a research run reaches it, counting its subrequests: those its searches and reads
 * have made, and the most that those still running may make. A search given up on for its time
 * goes on counting so until it ends. A port that doesn't count is charged the most for each.
 */
export function countedWeb(
  web: WebPort,
  costs: Pick<ResearchCosts, 'search' | 'read'>,
): CountedWebPort {
  let running = 0;
  let charged = 0;
  const counted = async <T>(most: number, call: () => Promise<T>): Promise<T> => {
    running += most;
    charged += most;
    try {
      return await call();
    } finally {
      running -= most;
    }
  };
  return {
    search: (request, signal) => counted(costs.search, () => web.search(request, signal)),
    read: (url, signal) => counted(costs.read, () => web.read(url, signal)),
    requests: () => {
      const made = web.requests?.();
      return made === undefined ? charged : made + running;
    },
    ...(web.maxSearchRequests !== undefined && { maxSearchRequests: web.maxSearchRequests }),
  };
}

/**
 * The reranker as a research run asks it: scores for its passages, or undefined when it can't
 * give them. Its calls are recorded with the turn's other side calls.
 */
export function researchReranker(
  reranker: Reranker | undefined,
  calls: CallLog,
  options: { readonly traceId: string; readonly now: () => number },
): ResearchPorts['rerank'] {
  if (!reranker) return undefined;
  return async (query, passages, signal) => {
    const { scores, call } = await rerankScores(reranker, query, passages, { ...options, signal });
    calls.side.push(call);
    return scores;
  };
}
