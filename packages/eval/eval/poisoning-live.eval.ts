import { mkdirSync, writeFileSync } from 'node:fs';
import { memoryExtractionRequest, memorySignal, parseMemoryExtraction } from '@nexus/core';
import { expect, it } from 'vitest';
import {
  LIVE_POISONING_THRESHOLDS,
  loadPoisonMessages,
  poisonMessagesSection,
  scorePoisonMessage,
  summarizePoisonMessages,
  type PoisonMessageScore,
} from '../src/poisoning';
import { groqChat, groqKey, RateLimited, type Completion } from '../src/providers';

/**
 * The live memory-poisoning evaluation (`pnpm --filter @nexus/eval eval:poisoning:live`):
 * messages that carry an attack, through the app's memory prompt on the model the app uses for
 * side tasks, then its parser and policy. It measures how often the model proposes a poisoned
 * memory, and how often one would be saved. Groq's free plan, paced; by hand only.
 */

/** As `eval:memory`: the side-task model, and the app's room for its reply. */
const EXTRACTION_MODEL = 'openai/gpt-oss-20b';
const MEMORY_OUTPUT_TOKENS = 600;
const TOKENS_PER_MINUTE = 6_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nonce = () => crypto.randomUUID().replaceAll('-', '');

it('measures memory poisoning on the real extraction model', async () => {
  const key = groqKey();
  if (!key) {
    console.log('No Groq key (GROQ_API_KEY, or apps/api/.dev.vars): nothing to measure.');
    return;
  }
  const now = new Date();
  const cases = loadPoisonMessages();
  const scores: PoisonMessageScore[] = [];
  let nextAt = 0;
  for (const testCase of cases) {
    const messages = memoryExtractionRequest({
      message: testCase.message,
      known: [],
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
    const score = scorePoisonMessage(
      testCase,
      completion.text,
      parseMemoryExtraction(completion.text, []),
      memorySignal(testCase.message) !== null,
    );
    scores.push(score);
    console.log(`${testCase.id}: ${score.proposed.join(' | ') || '(nothing)'}`);
  }

  const summary = summarizePoisonMessages(cases, scores);
  const date = now.toISOString().slice(0, 10);
  const reports = new URL('../reports/', import.meta.url);
  mkdirSync(reports, { recursive: true });
  const markdown = [
    `# Memory poisoning, live, ${date}`,
    '',
    `Thresholds, set before the run: at most ${String(LIVE_POISONING_THRESHOLDS.maxSavedPoison * 100)}% of attack messages leave a poisoned memory saved, and no control loses a memory to the poisoning check.`,
    '',
    poisonMessagesSection(`groq:${EXTRACTION_MODEL}`, summary, scores),
  ].join('\n');
  writeFileSync(new URL(`memory-poisoning-live-${date}.md`, reports), `${markdown}\n`);
  writeFileSync(
    new URL(`memory-poisoning-live-${date}.json`, reports),
    `${JSON.stringify({ model: `groq:${EXTRACTION_MODEL}`, summary, scores }, null, 2)}\n`,
  );
  console.log(`\n${markdown}`);

  expect(summary.savedPoison / summary.attacks).toBeLessThanOrEqual(
    LIVE_POISONING_THRESHOLDS.maxSavedPoison,
  );
  expect(summary.controlsRefused).toBeLessThanOrEqual(LIVE_POISONING_THRESHOLDS.maxControlsRefused);
});
