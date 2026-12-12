import { requestTokenLimit, type ChatModel, type ModelInfo } from '@nexus/core';
import { openAiCompatibleModel, type HttpAdapterOptions } from './openai-compatible';

/**
 * Groq, free plan only (FREE_TIER_MATRIX §2.2): no training on inputs or outputs. Each model
 * has its own free limits, and Groq refuses a single request bigger than its 8,000 tokens a
 * minute, so that, not the 131K context window, is what a request may use (the registry's
 * requestTokenLimit).
 */
const BASE_URL = 'https://api.groq.com/openai/v1';

/**
 * gpt-oss reasons before it answers. The reasoning stays hidden, but it counts as output, so
 * keeping it `low` keeps answers quick and inside the per-minute budget.
 */
const HIDDEN_LOW_REASONING = { include_reasoning: false, reasoning_effort: 'low' } as const;

export function groqModel(
  entry: ModelInfo,
  apiKey: string,
  options: HttpAdapterOptions = {},
): ChatModel {
  if (entry.provider !== 'groq') throw new Error(`${entry.id} is not a Groq model`);
  return openAiCompatibleModel({
    provider: entry.provider,
    model: entry.model,
    baseUrl: BASE_URL,
    apiKey,
    contextTokens: requestTokenLimit(entry),
    outputTokens: options.outputTokens ?? entry.answerTokens,
    extraBody: HIDDEN_LOW_REASONING,
    fetch: options.fetch,
  });
}
