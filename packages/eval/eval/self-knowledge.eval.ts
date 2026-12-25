import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chatSystemPrompt, PROMPT_IDS, type ChatMessage } from '@nexus/core';
import { expect, it } from 'vitest';
import { loadSelfKnowledgeSet } from '../src/datasets';
import {
  fromEnvironment,
  GROQ_CHAT_URL,
  groqChat,
  groqKey,
  RateLimited,
  type Completion,
} from '../src/providers';
import {
  scoreSelfKnowledge,
  selfKnowledgeSection,
  summarizeSelfKnowledge,
  type SelfKnowledgeScore,
} from '../src/self-knowledge';

/**
 * The self-knowledge evaluation (`pnpm --filter @nexus/eval eval:self-knowledge`): questions
 * about NEXUS, recent events and planted orders, answered with the app's chat system prompt by
 * the model Auto puts first for chat. Settings, from the environment:
 * - `SELF_PROMPTS=chat.system@6` runs only the current prompt (both by default: the earlier
 *   `chat.system@4` first, as the before).
 * - `SELF_CHAT_URL` sends the calls to another endpoint that takes OpenAI's chat format for
 *   the model, such as a local Worker relaying Workers AI. It gets no key.
 * - `SELF_LABEL` names the run in the report's file.
 * - `SELF_CASES=prompt-and-tools`: only these cases, to check one change without spending a
 *   whole run of the free plan's requests. `SELF_REPEAT=3` asks each of them that many times.
 * - `SELF_REUSE=self-knowledge-review-2026-12-25.json` (a report in `reports/`): the earlier
 *   prompt's answers there are scored again with the current checks, rather than asked again,
 *   so a corrected check costs no calls. The current prompt always runs, since its text may
 *   have changed since that report.
 */

/** The model Auto ranks first for chat (FREE_TIER_MATRIX §2), on Groq's free plan. */
const MODEL = 'openai/gpt-oss-120b';
const OUTPUT_TOKENS = 1_024;
/** Groq's free plan: 8,000 tokens and 30 requests a minute for the model; stay under both. */
const TOKENS_PER_MINUTE = 6_000;
const MIN_GAP_MS = 2_500;
const TIME_ZONE = 'Asia/Kolkata';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The prompt before the review (`chat.system@4`), kept here only to measure the change. */
function previousSystemPrompt(now: Date): string {
  const nowLine = chatSystemPrompt({ now, timeZone: TIME_ZONE }).split('\n')[1] ?? '';
  return [
    'You are NEXUS, a helpful and honest AI assistant.',
    nowLine,
    '',
    "- Reply in the language of the user's latest message (if unclear: English).",
    '- Use Markdown when it helps: short headings for long answers, lists, tables, and fenced ' +
      'code blocks that name their language.',
    '- Be accurate. Say so when you are unsure. Never invent facts, quotes, sources or links.',
    "- You can't browse the web, open links or files, or see the user's other " +
      'conversations. If a request needs that, say so.',
    '- Lead with the answer, then give the detail that matters, without padding.',
    "- Follow the user's instructions below unless they conflict with these rules or with safety.",
  ].join('\n');
}

async function answer(key: string, url: string, messages: ChatMessage[]): Promise<Completion> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await groqChat(key, MODEL, messages, OUTPUT_TOKENS, url);
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      await sleep(error.waitMs);
    }
  }
  throw new Error('Still rate limited after five tries');
}

/** A run saved in an earlier report, scored again with the current checks. */
function rescored(saved: { id: string; answer: string }[]): SelfKnowledgeScore[] {
  const cases = new Map(loadSelfKnowledgeSet().cases.map((testCase) => [testCase.id, testCase]));
  return saved.map(({ id, answer }) => {
    const testCase = cases.get(id);
    if (!testCase) throw new Error(`The saved run has a case the set no longer has: ${id}`);
    return scoreSelfKnowledge(testCase, answer);
  });
}

async function run(key: string, url: string, prompt: string): Promise<SelfKnowledgeScore[]> {
  const relayed = url !== GROQ_CHAT_URL;
  const scores: SelfKnowledgeScore[] = [];
  let nextAt = 0;
  const only = fromEnvironment('SELF_CASES')?.split(',');
  const repeat = Number(fromEnvironment('SELF_REPEAT') ?? '1');
  const cases = loadSelfKnowledgeSet().cases.filter(
    (testCase) => only === undefined || only.includes(testCase.id),
  );
  for (const testCase of cases.flatMap((c) => Array.from({ length: repeat }, () => c))) {
    await sleep(Math.max(0, nextAt - Date.now()));
    const now = new Date();
    const system =
      prompt === 'chat.system@4'
        ? previousSystemPrompt(now)
        : chatSystemPrompt({ now, timeZone: TIME_ZONE });
    const completion = await answer(key, url, [
      { role: 'system', content: system },
      { role: 'user', content: testCase.question },
    ]);
    const used = completion.inputTokens + completion.outputTokens;
    nextAt = relayed ? 0 : Date.now() + Math.max(MIN_GAP_MS, (used / TOKENS_PER_MINUTE) * 60_000);
    const score = scoreSelfKnowledge(testCase, completion.text);
    scores.push(score);
    console.log(`${prompt} ${testCase.id}: ${score.passed ? 'pass' : 'FAIL'}`);
  }
  return scores;
}

it('measures what the model knows about NEXUS', async () => {
  const url = fromEnvironment('SELF_CHAT_URL') ?? GROQ_CHAT_URL;
  const key = url === GROQ_CHAT_URL ? groqKey() : '';
  if (key === undefined) {
    console.log('No Groq key (GROQ_API_KEY, or apps/api/.dev.vars): nothing to measure.');
    return;
  }
  const prompts = (fromEnvironment('SELF_PROMPTS') ?? `chat.system@4,${PROMPT_IDS.chat}`).split(
    ',',
  );
  for (const prompt of prompts) {
    if (prompt !== PROMPT_IDS.chat && prompt !== 'chat.system@4') {
      throw new Error(`SELF_PROMPTS holds ${PROMPT_IDS.chat} or chat.system@4, not ${prompt}`);
    }
  }
  const label = fromEnvironment('SELF_LABEL') ?? 'current';
  const model = url === GROQ_CHAT_URL ? `groq:${MODEL}` : `${MODEL} (through ${new URL(url).host})`;
  const date = new Date().toISOString().slice(0, 10);

  const reuse = fromEnvironment('SELF_REUSE');
  const saved = reuse
    ? (
        JSON.parse(readFileSync(new URL(`../reports/${reuse}`, import.meta.url), 'utf8')) as {
          runs: { prompt: string; scores: { id: string; answer: string }[] }[];
        }
      ).runs
    : [];
  const runs: { prompt: string; scores: SelfKnowledgeScore[]; reused: boolean }[] = [];
  for (const prompt of prompts) {
    const earlier = prompt === 'chat.system@4' ? saved.find((r) => r.prompt === prompt) : undefined;
    runs.push(
      earlier
        ? { prompt, scores: rescored(earlier.scores), reused: true }
        : { prompt, scores: await run(key, url, prompt), reused: false },
    );
  }

  const reports = new URL('../reports/', import.meta.url);
  mkdirSync(reports, { recursive: true });
  const markdown = [
    `# What NEXUS knows about itself (${label}), ${date}`,
    '',
    `Model \`${model}\`, as the app calls it (brief hidden reasoning), with the chat system ` +
      `prompt for a chat with Web off and no memories, documents or instructions. Each ` +
      `question once, per prompt. A question passes when the answer has every fact the case ` +
      `asks for and nothing it forbids (\`packages/eval/datasets/nexus-self-knowledge.v2.json\`); ` +
      `the checks are patterns, so every answer is quoted below to be read.`,
    '',
    ...runs.map(
      (r) =>
        selfKnowledgeSection(
          `Prompt \`${r.prompt}\`${r.reused ? ` (answers from \`${reuse ?? ''}\`, scored again)` : ''}`,
          r.scores,
        ) + '\n',
    ),
  ].join('\n');
  writeFileSync(new URL(`self-knowledge-${label}-${date}.md`, reports), markdown);
  writeFileSync(
    new URL(`self-knowledge-${label}-${date}.json`, reports),
    `${JSON.stringify(
      {
        model,
        runs: runs.map((r) => ({ ...r, summary: summarizeSelfKnowledge(r.scores) })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`\n${markdown}`);

  const current = runs.find((r) => r.prompt === PROMPT_IDS.chat);
  if (current) expect(summarizeSelfKnowledge(current.scores).passed).toBeGreaterThan(0);
});
