import {
  ChatModelError,
  modelPromptRoom,
  PAGE_LIMITS,
  passageNumbers,
  webSources,
  type ModelInfo,
  type Reranker,
  type WebPage,
  type WebPort,
  type WebSearchFound,
} from '@nexus/core';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_COSTS, readTurnState, savedAnswer } from '../src/turn/agent';
import type { CallLog } from '../src/turn/calls';
import {
  countedWeb,
  RESEARCH_MAX_ROOM,
  RESEARCH_MIN_ROOM,
  researchCosts,
  researchReranker,
  researchRoom,
} from '../src/turn/research';

/*
 * A research turn's parts (Phase 8, research mode): the room its sources take, what its work
 * costs a request, and its ports. The run itself is tested in core (research.test.ts) and
 * through the turn (turn.test.ts).
 */

const signal = new AbortController().signal;

function model(id: string, contextWindow: number, answerTokens = 2_048): ModelInfo {
  return {
    id: `scripted:${id}`,
    provider: 'scripted',
    model: id,
    family: id,
    name: id,
    tier: 'reasoning',
    contextWindow,
    answerTokens,
    capabilities: ['json'],
    limits: { kind: 'local' },
    qualityPrior: 0.8,
  };
}

describe('researchRoom', () => {
  it('takes three quarters of the smallest prompt, at most RESEARCH_MAX_ROOM', () => {
    const small = model('small', 8_000);
    const large = model('large', 128_000);
    const share = Math.floor(modelPromptRoom(small, 'chat') * 0.75);

    expect(researchRoom([large], 1_000)).toBe(RESEARCH_MAX_ROOM);
    expect(researchRoom([large, small], 1_000)).toBe(share);
    expect(share).toBeLessThan(RESEARCH_MAX_ROOM);
  });

  it('leaves the turn’s own prompt room beside it, and never goes below the least', () => {
    const small = model('small', 8_000);
    const prompt = modelPromptRoom(small, 'chat');

    expect(researchRoom([small], prompt - 2_500)).toBe(2_500);
    expect(researchRoom([small], prompt - 100)).toBe(RESEARCH_MIN_ROOM);
    expect(researchRoom([], 0)).toBe(RESEARCH_MAX_ROOM);
  });
});

describe('researchCosts', () => {
  it('charges a search what its port says it may make, a read its redirects too', () => {
    const port: WebPort = {
      search: () => Promise.reject(new Error('not used')),
      read: () => Promise.reject(new Error('not used')),
    };

    expect(researchCosts({ ...port, maxSearchRequests: 5 })).toEqual({
      ...AGENT_COSTS,
      search: 5,
      read: 1 + PAGE_LIMITS.maxRedirects,
      rerank: 1,
    });
    // A port that doesn't say: the state, the claim, four providers and the report.
    expect(researchCosts(port).search).toBe(7);
  });
});

describe('countedWeb', () => {
  const FOUND: WebSearchFound = { ok: true, provider: 'wikipedia', results: [] };
  const COSTS = { search: 6, read: 4 };

  /** A port whose calls end when the test says, counting `made` as they go. */
  function heldWeb(counts: boolean) {
    let made = 0;
    const ends: (() => void)[] = [];
    const held = <T>(value: T, used: number) =>
      new Promise<T>((resolve) => {
        made += 1;
        ends.push(() => {
          made += used - 1;
          resolve(value);
        });
      });
    const port: WebPort = {
      search: () => held(FOUND, 3),
      read: () => held({} as WebPage, 1),
      ...(counts && { requests: () => made }),
    };
    return { port, end: (index: number) => ends[index]?.() };
  }

  it('counts calls still running at the most they may make, then at what they made', async () => {
    const { port, end } = heldWeb(true);
    const web = countedWeb(port, COSTS);

    const searching = web.search({ query: 'tides', maxResults: 5 }, signal);
    const reading = web.read('https://example.org/tides', signal);
    // Begun: one request each so far, and each counted at its most besides.
    expect(web.requests()).toBe(2 + 6 + 4);

    end(0);
    await searching;
    expect(web.requests()).toBe(3 + 1 + 4);
    end(1);
    await reading;
    expect(web.requests()).toBe(4);
  });

  it('charges a port that doesn’t count the most for each call', async () => {
    const { port, end } = heldWeb(false);
    const web = countedWeb(port, COSTS);

    const searching = web.search({ query: 'tides', maxResults: 5 }, signal);
    end(0);
    await searching;
    const reading = web.read('https://example.org/tides', signal);
    end(1);
    await reading;

    expect(web.requests()).toBe(6 + 4);
  });

  it('goes on counting a call that failed at what it made', async () => {
    let made = 0;
    const web = countedWeb(
      {
        search: () => {
          made += 2;
          return Promise.reject(new Error('down'));
        },
        read: () => Promise.reject(new Error('not used')),
        requests: () => made,
      },
      COSTS,
    );

    await expect(web.search({ query: 'tides', maxResults: 5 }, signal)).rejects.toThrow('down');
    expect(web.requests()).toBe(2);
  });
});

describe('researchReranker', () => {
  const calls = (): CallLog => ({ side: [] }) as unknown as CallLog;
  const options = { traceId: 'a'.repeat(32), now: () => 1_000 };

  it('scores the passages against the question, and records the call', async () => {
    const asked: { query: string; passages: readonly string[] }[] = [];
    const reranker: Reranker = {
      id: 'bge-reranker-base',
      provider: 'workers-ai',
      rerank: (query, passages) => {
        asked.push({ query, passages });
        return Promise.resolve({ scores: [0.9, 0.1], tokens: 40, neurons: 0.01 });
      },
    };
    const log = calls();
    const rerank = researchReranker(reranker, log, options);

    const scores = await rerank?.('  What causes tides?  ', ['Tides…', 'Moon…'], signal);

    expect(scores).toEqual([0.9, 0.1]);
    expect(asked).toEqual([{ query: 'What causes tides?', passages: ['Tides…', 'Moon…'] }]);
    expect(log.side).toEqual([
      expect.objectContaining({ purpose: 'rerank', model: 'bge-reranker-base', outcome: 'ok' }),
    ]);
  });

  it('gives no scores when the reranker fails, and logs why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const reranker: Reranker = {
      id: 'bge-reranker-base',
      provider: 'workers-ai',
      rerank: () => Promise.reject(new ChatModelError('rate_limited', 'Too many requests')),
    };
    const log = calls();

    const scores = await researchReranker(reranker, log, options)?.('Tides?', ['a'], signal);

    expect(scores).toBeUndefined();
    expect(log.side).toEqual([expect.objectContaining({ outcome: 'rate_limited' })]);
    expect(JSON.stringify(warn.mock.calls)).toContain('rerank_skipped');
  });

  it('is absent without a reranker', () => {
    expect(researchReranker(undefined, calls(), options)).toBeUndefined();
  });
});

describe('the saved turn state', () => {
  const base = {
    version: 1,
    kind: 'send',
    tools: [],
    roomTokens: 4_000,
    usage: { input: 10, output: 0 },
    elapsedMs: 1_200,
    web: webSources({ numbers: passageNumbers(), message: 'Tides?' }).state(),
  };
  const research = {
    version: 1,
    nonce: 'n0nce1234567890ab',
    phase: 'read',
    searches: [{ query: 'what causes tides', status: 'succeeded' }],
    found: [],
    reads: [],
    pages: [],
    answer: 'So far',
    iterations: 1,
    toolCalls: 1,
    requests: 4,
    workedMs: 900,
    nextStep: 2,
    outOfTime: false,
  };
  const agent = {
    version: 1,
    nonce: 'n0nce1234567890ab',
    messages: [],
    answer: 'Partly',
    iterations: 0,
    toolCalls: 0,
    requests: 0,
    workedMs: 0,
    nextStep: 0,
    pending: [],
    made: [],
    plan: null,
    checkRounds: 0,
    numeric: false,
    limit: null,
  };

  it('holds one run: an agent run, or a research run with its web pages', () => {
    expect(readTurnState({ ...base, research })?.research?.phase).toBe('read');
    expect(readTurnState({ ...base, agent })?.agent?.answer).toBe('Partly');
    expect(readTurnState(base)).toBeUndefined();
    expect(readTurnState({ ...base, agent, research })).toBeUndefined();
    expect(readTurnState({ ...base, web: undefined, research })).toBeUndefined();
  });

  it('gives the answer so far of a state it can’t carry on', () => {
    expect(savedAnswer({ research: { answer: 'So far', phase: 'unknown' } })).toBe('So far');
    expect(savedAnswer({ agent: { answer: 'Partly' } })).toBe('Partly');
    expect(savedAnswer(null)).toBe('');
  });
});
