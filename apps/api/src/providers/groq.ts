import type { ChatModel } from '@nexus/core';
import { openAiCompatibleModel } from './openai-compatible';

/**
 * Groq, free tier only (FREE_TIER_MATRIX §2): no training on inputs or outputs. Its free limits
 * are per model: 30 requests a minute, 1,000 a day, 8,000 tokens a minute and 200,000 a day.
 * Groq refuses one request that needs more than the 8K a minute, prompt and answer reserve
 * together, so that, not the 131K context window, is what a request may use.
 */
const BASE_URL = 'https://api.groq.com/openai/v1';
const FREE_TOKENS_PER_MINUTE = 8_000;

/**
 * gpt-oss reasons before it answers. The reasoning stays hidden, but it counts as output, so
 * keeping it `low` keeps answers quick and inside the per-minute budget.
 */
const HIDDEN_LOW_REASONING = { include_reasoning: false, reasoning_effort: 'low' } as const;

/** The model that writes answers. */
export function groqChatModel(apiKey: string, fetcher?: typeof fetch): ChatModel {
  return openAiCompatibleModel({
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    baseUrl: BASE_URL,
    apiKey,
    contextTokens: FREE_TOKENS_PER_MINUTE,
    outputTokens: 2_048,
    extraBody: HIDDEN_LOW_REASONING,
    fetch: fetcher,
  });
}

/** The small, fast model for side tasks (titles, summaries), with its own free limits. */
export function groqSideModel(apiKey: string, fetcher?: typeof fetch): ChatModel {
  return openAiCompatibleModel({
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    baseUrl: BASE_URL,
    apiKey,
    contextTokens: FREE_TOKENS_PER_MINUTE,
    outputTokens: 1_024,
    extraBody: HIDDEN_LOW_REASONING,
    fetch: fetcher,
  });
}
