/**
 * The model registry (ARCHITECTURE §7): every model NEXUS may call. Each one is free, and the
 * router and the adapters use nothing else, so a paid model can't be called by mistake.
 *
 * Checked against each provider's own pages on 2026-12-12; FREE_TIER_MATRIX §2 lists the
 * sources. Free models come and go often, so re-check them before each deployment.
 */

/**
 * Provider ids, as in `model_providers.id`. `scripted` is the offline test model: it has no
 * models here, and the API refuses it outside development and tests.
 */
export type ProviderId = 'groq' | 'workers-ai' | 'gemini' | 'ollama' | 'scripted';

/**
 * Whether a provider's free tier may use what it is sent for training or human review. Only
 * Gemini's may, so the router never sends it private context (ADR-016).
 */
export type DataPolicy = 'no_training' | 'may_train_free_tier';

export interface ProviderInfo {
  readonly id: ProviderId;
  /** How the app names the provider, as in "gpt-oss-120b · Groq". */
  readonly name: string;
  readonly dataPolicy: DataPolicy;
  /** Runs on the developer's own computer, which a deployed Worker can't reach. */
  readonly localOnly: boolean;
  /**
   * When daily limits start again: Groq refills them continuously, Workers AI resets at
   * midnight UTC and Gemini at midnight Pacific time. Ollama has none.
   */
  readonly dailyReset: 'rolling' | 'midnight-utc' | 'midnight-pacific' | 'none';
  /** Workers AI's free allowance: neurons a day, shared by all its models. */
  readonly neuronsPerDay?: number;
  /** Only for tests and development without a key: never a real provider. */
  readonly testOnly?: boolean;
}

export const PROVIDERS: Readonly<Record<ProviderId, ProviderInfo>> = {
  groq: {
    id: 'groq',
    name: 'Groq',
    dataPolicy: 'no_training',
    localOnly: false,
    dailyReset: 'rolling',
  },
  'workers-ai': {
    id: 'workers-ai',
    name: 'Cloudflare',
    dataPolicy: 'no_training',
    localOnly: false,
    dailyReset: 'midnight-utc',
    neuronsPerDay: 10_000,
  },
  gemini: {
    id: 'gemini',
    name: 'Google',
    dataPolicy: 'may_train_free_tier',
    localOnly: false,
    dailyReset: 'midnight-pacific',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama',
    dataPolicy: 'no_training',
    localOnly: true,
    dailyReset: 'none',
  },
  scripted: {
    id: 'scripted',
    name: 'Offline test model',
    dataPolicy: 'no_training',
    localOnly: true,
    dailyReset: 'none',
    testOnly: true,
  },
};

/** The provider with this id, if there is one. */
export function findProvider(id: string): ProviderInfo | undefined {
  return Object.values(PROVIDERS).find((provider) => provider.id === id);
}

/**
 * The work a model suits: `fast` for side tasks and quick replies, `balanced` for everyday
 * chat, `reasoning` for the hardest questions, code and research.
 */
export type ModelTier = 'fast' | 'balanced' | 'reasoning';

/**
 * What a model can do beyond plain text. `reasoning` means it thinks before it answers: the
 * hidden thinking counts as output, so adapters keep it short.
 */
export type Capability = 'tools' | 'json' | 'vision' | 'reasoning';

/** A model's free limits, as its provider states them. */
export type FreeLimits =
  | {
      readonly kind: 'published';
      readonly requestsPerMinute: number;
      readonly requestsPerDay?: number;
      readonly tokensPerMinute?: number;
      readonly tokensPerDay?: number;
    }
  /** Gemini: only AI Studio shows a project's limits, and its 429s say when one is reached. */
  | { readonly kind: 'unpublished' }
  /** Ollama: limited only by this computer. */
  | { readonly kind: 'local' };

export interface ModelInfo {
  /** The registry id, `provider:model` (as in `models.id`). */
  readonly id: string;
  readonly provider: ProviderId;
  /** The model's name at its provider. */
  readonly model: string;
  /**
   * The underlying model, shared by every provider that runs it (ADR-017). Falling back within
   * a family keeps answers alike.
   */
  readonly family: string;
  /** How the app names the model. */
  readonly name: string;
  readonly tier: ModelTier;
  /** The most tokens the provider serves in one request, prompt and answer together. */
  readonly contextWindow: number;
  /** The longest answer the provider allows, when it says. */
  readonly maxOutputTokens?: number;
  /** Tokens reserved for each answer, hidden reasoning included. */
  readonly answerTokens: number;
  readonly capabilities: readonly Capability[];
  readonly limits: FreeLimits;
  /** Workers AI only: the neurons each million input and output tokens use up. */
  readonly neurons?: { readonly input: number; readonly output: number };
  /**
   * A starting guess at answer quality, from 0 to 1, for the router's scoring. Phase 12 tunes
   * it from measured results.
   */
  readonly qualityPrior: number;
}

/**
 * Groq's free plan gives each model its own limits; these are gpt-oss's (FREE_TIER_MATRIX §2.2).
 * The requests a day are what Groq's own headers state for this organization (100, measured on
 * 2026-12-15), not the 1,000 its documentation lists: planning past them only meets its refusals.
 */
const GROQ_FREE: FreeLimits = {
  kind: 'published',
  requestsPerMinute: 30,
  requestsPerDay: 100,
  tokensPerMinute: 8_000,
  tokensPerDay: 200_000,
};

/** Workers AI allows 300 requests a minute for each text model; the neurons are a daily total. */
const WORKERS_AI_FREE: FreeLimits = { kind: 'published', requestsPerMinute: 300 };

function entry(info: Omit<ModelInfo, 'id'>): ModelInfo {
  return { id: `${info.provider}:${info.model}`, ...info };
}

export const MODELS: readonly ModelInfo[] = [
  // Groq: the fastest. Its 8,000 tokens a minute cap each request (FREE_TIER_MATRIX §2.2).
  entry({
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    family: 'gpt-oss-120b',
    name: 'gpt-oss-120b',
    tier: 'reasoning',
    contextWindow: 131_072,
    maxOutputTokens: 65_536,
    answerTokens: 2_048,
    capabilities: ['tools', 'json', 'reasoning'],
    limits: GROQ_FREE,
    qualityPrior: 0.8,
  }),
  entry({
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    family: 'gpt-oss-20b',
    name: 'gpt-oss-20b',
    tier: 'fast',
    contextWindow: 131_072,
    maxOutputTokens: 65_536,
    answerTokens: 2_048,
    capabilities: ['tools', 'json', 'reasoning'],
    limits: GROQ_FREE,
    qualityPrior: 0.6,
  }),

  // Workers AI: the same gpt-oss models (ADR-017), and Gemma for images (FREE_TIER_MATRIX §2.3).
  entry({
    provider: 'workers-ai',
    model: '@cf/openai/gpt-oss-120b',
    family: 'gpt-oss-120b',
    name: 'gpt-oss-120b',
    tier: 'reasoning',
    contextWindow: 128_000,
    answerTokens: 4_096,
    capabilities: ['tools', 'reasoning'],
    limits: WORKERS_AI_FREE,
    neurons: { input: 31_818, output: 68_182 },
    qualityPrior: 0.8,
  }),
  entry({
    provider: 'workers-ai',
    model: '@cf/openai/gpt-oss-20b',
    family: 'gpt-oss-20b',
    name: 'gpt-oss-20b',
    tier: 'fast',
    contextWindow: 128_000,
    answerTokens: 4_096,
    capabilities: ['tools', 'reasoning'],
    limits: WORKERS_AI_FREE,
    neurons: { input: 18_182, output: 27_273 },
    qualityPrior: 0.6,
  }),
  entry({
    provider: 'workers-ai',
    model: '@cf/google/gemma-4-26b-a4b-it',
    family: 'gemma-4-26b-a4b',
    name: 'Gemma 4 26B',
    tier: 'balanced',
    contextWindow: 256_000,
    answerTokens: 4_096,
    capabilities: ['tools', 'vision', 'reasoning'],
    limits: WORKERS_AI_FREE,
    neurons: { input: 9_091, output: 27_273 },
    qualityPrior: 0.65,
  }),

  // Gemini: free models only, and only with consent (ADR-016; FREE_TIER_MATRIX §2.1). Google
  // recommends these two for new projects.
  entry({
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    family: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    tier: 'reasoning',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    answerTokens: 8_192,
    capabilities: ['tools', 'json', 'vision', 'reasoning'],
    limits: { kind: 'unpublished' },
    qualityPrior: 0.85,
  }),
  entry({
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    family: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash-Lite',
    tier: 'fast',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    answerTokens: 8_192,
    capabilities: ['tools', 'json', 'vision', 'reasoning'],
    limits: { kind: 'unpublished' },
    qualityPrior: 0.6,
  }),

  // Ollama, on this computer only (FREE_TIER_MATRIX §2.4). With under 24 GB of graphics
  // memory, Ollama serves 4K tokens a request unless its context-length setting is raised.
  entry({
    provider: 'ollama',
    model: 'qwen3.5:4b',
    family: 'qwen3.5-4b',
    name: 'Qwen 3.5 4B',
    tier: 'fast',
    contextWindow: 4_096,
    answerTokens: 1_024,
    capabilities: ['tools', 'vision', 'reasoning'],
    limits: { kind: 'local' },
    qualityPrior: 0.4,
  }),
];

/**
 * Tokens reserved for a side task's answer (a title, a summary): short work, so a smaller share
 * of each request than a chat answer's.
 */
export const SIDE_TASK_ANSWER_TOKENS = 1_024;

/** The model with this registry id, if NEXUS may call it. */
export function findModel(id: string): ModelInfo | undefined {
  return MODELS.find((model) => model.id === id);
}

/**
 * The most tokens one request may use, prompt and answer together: the context window, or the
 * provider's tokens-per-minute limit when that is smaller (Groq: 8,000). Groq refuses a single
 * request bigger than its per-minute limit.
 */
export function requestTokenLimit(model: ModelInfo): number {
  const perMinute = model.limits.kind === 'published' ? model.limits.tokensPerMinute : undefined;
  return Math.min(model.contextWindow, perMinute ?? Number.POSITIVE_INFINITY);
}
