import { requestTokenLimit, type ChatModel, type ModelInfo } from '@nexus/core';
import { openAiCompatibleModel, type HttpAdapterOptions } from './openai-compatible';

/**
 * Ollama on this computer (FREE_TIER_MATRIX §2.4), through its OpenAI-compatible API at
 * OLLAMA_BASE_URL, e.g. http://localhost:11434/v1. Development only: a deployed Worker can't
 * reach it. Ollama needs no key, but the header must hold something.
 */
const PLACEHOLDER_KEY = 'ollama';

/** Loading a model into memory delays the first answer, sometimes by tens of seconds. */
const CONNECT_TIMEOUT_MS = 90_000;

export function ollamaModel(
  entry: ModelInfo,
  baseUrl: string,
  options: HttpAdapterOptions = {},
): ChatModel {
  if (entry.provider !== 'ollama') throw new Error(`${entry.id} is not an Ollama model`);
  return openAiCompatibleModel({
    provider: entry.provider,
    model: entry.model,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: PLACEHOLDER_KEY,
    contextTokens: requestTokenLimit(entry),
    outputTokens: options.outputTokens ?? entry.answerTokens,
    // Thinking would fill the small local context: switch it off.
    extraBody: { reasoning_effort: 'none' },
    maxTokensFields: ['max_tokens'],
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    fetch: options.fetch,
  });
}
