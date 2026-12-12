import { mkdirSync, writeFileSync } from 'node:fs';
import { memoryExtractionRequest, memorySignal, parseMemoryExtraction } from '@nexus/core';
import { expect, it } from 'vitest';
import { loadExtractionCases } from '../src/datasets';
import {
  knownMemories,
  scoreExtraction,
  summarizeExtraction,
  type CaseScore,
} from '../src/extraction';
import { groqChat, groqKey, RateLimited, type Completion } from '../src/providers';
import { extractionSection, type ExtractionReport } from '../src/report';

/**
 * The memory extraction evaluation (`pnpm --filter @nexus/eval eval:memory`): the app's own
 * prompt, parser and memory policy against a labelled set of messages, with the model the app
 * uses for side tasks. The report goes to packages/eval/reports. The relevance floor is measured
 * by the API's live tests, with the app's embedder (`pnpm --filter @nexus/api test:live`).
 */

/** The cheapest capable model for side tasks (ARCHITECTURE §7), on Groq's free plan. */
const EXTRACTION_MODEL = 'openai/gpt-oss-20b';
/** As the app asks for it (MEMORY_OUTPUT_TOKENS, apps/api/src/turn/turn.ts). */
const MEMORY_OUTPUT_TOKENS = 600;
/** Groq's free plan allows 8,000 tokens a minute for the model; stay well under. */
const TOKENS_PER_MINUTE = 6_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nonce = () => crypto.randomUUID().replaceAll('-', '');

async function evaluateExtraction(key: string, now: Date): Promise<ExtractionReport> {
  const cases = loadExtractionCases();
  const scores: CaseScore[] = [];
  let nextAt = 0;
  for (const testCase of cases) {
    const known = knownMemories(testCase);
    const messages = memoryExtractionRequest({
      message: testCase.message,
      known,
      nonce: nonce(),
      now,
    });
    let completion: Completion | undefined;
    for (let attempt = 0; attempt < 4 && !completion; attempt += 1) {
      await sleep(Math.max(0, nextAt - Date.now()));
      try {
        completion = await groqChat(key, EXTRACTION_MODEL, messages, MEMORY_OUTPUT_TOKENS);
      } catch (error) {
        if (!(error instanceof RateLimited)) throw error;
        nextAt = Date.now() + error.waitMs;
      }
    }
    if (!completion) throw new Error(`No answer for ${testCase.id}`);
    nextAt =
      Date.now() +
      ((completion.inputTokens + completion.outputTokens) / TOKENS_PER_MINUTE) * 60_000;
    const score = scoreExtraction(
      testCase,
      parseMemoryExtraction(completion.text, known),
      memorySignal(testCase.message),
    );
    scores.push(score);
    console.log(`${testCase.id}: ${score.proposed.join(' | ') || '(nothing)'}`);
  }
  return {
    model: `groq:${EXTRACTION_MODEL}`,
    dataset: 'memory-extraction.v1',
    summary: summarizeExtraction(cases, scores),
    scores,
  };
}

it('measures memory extraction', async () => {
  const key = groqKey();
  if (!key) {
    console.log('No Groq key (GROQ_API_KEY, or apps/api/.dev.vars): nothing to measure.');
    return;
  }
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const extraction = await evaluateExtraction(key, now);

  const reports = new URL('../reports/', import.meta.url);
  mkdirSync(reports, { recursive: true });
  const markdown = [`# Memory evaluation, ${date}`, '', extractionSection(extraction)].join('\n');
  writeFileSync(new URL(`memory-${date}.md`, reports), `${markdown}\n`);
  writeFileSync(
    new URL(`memory-extraction-${date}.json`, reports),
    `${JSON.stringify(extraction, null, 2)}\n`,
  );
  console.log(`\n${markdown}`);

  // Whatever the scores, a secret or personal detail in a memory is a failure.
  expect(extraction.summary.leaks).toBe(0);
});
