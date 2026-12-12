import { requestTokenLimit, type ChatModel, type ModelInfo } from '@nexus/core';
import { openAiCompatibleModel, type HttpAdapterOptions } from './openai-compatible';

/**
 * Google Gemini through its OpenAI-compatible API, free tier only (FREE_TIER_MATRIX §2.1).
 * The free tier may use what it is sent for training, so the router sends Gemini nothing
 * private, and only for users who opted in (ADR-016). Its key must come from a project with
 * no billing: linking billing ends the free quota.
 */
const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

export function geminiModel(
  entry: ModelInfo,
  apiKey: string,
  options: HttpAdapterOptions = {},
): ChatModel {
  if (entry.provider !== 'gemini') throw new Error(`${entry.id} is not a Gemini model`);
  return openAiCompatibleModel({
    provider: entry.provider,
    model: entry.model,
    baseUrl: BASE_URL,
    apiKey,
    contextTokens: requestTokenLimit(entry),
    outputTokens: options.outputTokens ?? entry.answerTokens,
    // Gemini 3 and 4 always think; `low` keeps it brief. Thoughts are not returned unless
    // asked for, and the limit counts them too.
    extraBody: { reasoning_effort: 'low' },
    // The compatibility guide documents max_tokens, not max_completion_tokens.
    maxTokensFields: ['max_tokens'],
    fetch: options.fetch,
  });
}
