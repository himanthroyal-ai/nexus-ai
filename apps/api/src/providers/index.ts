import {
  answerReserve,
  AppError,
  MODELS,
  promptRoom,
  requestTokenLimit,
  withJsonToolCalls,
  type ChatModel,
  type ContextLimits,
  type ModelInfo,
  type ProviderId,
} from '@nexus/core';
import { AUTO_MODEL } from '@nexus/shared';
import { geminiModel } from './gemini';
import { groqModel } from './groq';
import { ollamaModel } from './ollama';
import { SCRIPTED_MODELS, scriptedModel } from './scripted';
import { workersAiModel } from './workers-ai';

/** What a model is called for: an answer, or a side task with a smaller answer reserve. */
export type Purpose = 'chat' | 'side';

/** The models one deployment routes between (ARCHITECTURE §7), and how to call each. */
export interface ModelCatalog {
  /** The registry entries the router chooses from. */
  readonly models: readonly ModelInfo[];
  /** The providers set up here. */
  readonly available: ReadonlySet<ProviderId>;
  /** The adapter that calls `entry`, its answer sized for `purpose`. */
  adapter(entry: ModelInfo, purpose: Purpose): ChatModel;
}

/**
 * Ollama's address, in development only: a deployed Worker can't reach this computer, so a
 * deployment that sets it is misconfigured.
 */
function ollamaBaseUrl(env: Cloudflare.Env): string | undefined {
  if (!env.OLLAMA_BASE_URL) return undefined;
  if (env.ENVIRONMENT !== 'development') {
    throw new Error('OLLAMA_BASE_URL is refused outside development');
  }
  return env.OLLAMA_BASE_URL;
}

/**
 * The providers set up here: Groq and Gemini by their keys, Workers AI unless switched off
 * (there is no Cloudflare login: tests, CI, and local runs without one), Ollama by its address.
 */
export function configuredProviders(env: Cloudflare.Env): ReadonlySet<ProviderId> {
  const providers = new Set<ProviderId>();
  if (env.GROQ_API_KEY) providers.add('groq');
  if (env.WORKERS_AI !== 'off') providers.add('workers-ai');
  if (env.GEMINI_API_KEY) providers.add('gemini');
  if (ollamaBaseUrl(env)) providers.add('ollama');
  return providers;
}

/**
 * The adapter for one registry model, or undefined when its provider isn't set up here. A model
 * without tool calls of its own gets them through JSON (ARCHITECTURE §5.3).
 */
export function chatModelFor(
  entry: ModelInfo,
  env: Cloudflare.Env,
  purpose: Purpose = 'chat',
): ChatModel | undefined {
  const model = providerModel(entry, env, purpose);
  if (model === undefined || entry.capabilities.includes('tools')) return model;
  return withJsonToolCalls(model);
}

function providerModel(
  entry: ModelInfo,
  env: Cloudflare.Env,
  purpose: Purpose,
): ChatModel | undefined {
  const outputTokens = answerReserve(entry, purpose);
  switch (entry.provider) {
    case 'groq':
      return env.GROQ_API_KEY ? groqModel(entry, env.GROQ_API_KEY, { outputTokens }) : undefined;
    case 'workers-ai':
      return env.WORKERS_AI === 'off' ? undefined : workersAiModel(entry, env.AI, { outputTokens });
    case 'gemini':
      return env.GEMINI_API_KEY
        ? geminiModel(entry, env.GEMINI_API_KEY, { outputTokens })
        : undefined;
    case 'ollama': {
      const baseUrl = ollamaBaseUrl(env);
      return baseUrl ? ollamaModel(entry, baseUrl, { outputTokens }) : undefined;
    }
    case 'scripted':
      return undefined;
  }
}

/** The models answers may come from here, and the providers set up; see modelCatalog. */
export type ModelChoices = Pick<ModelCatalog, 'models' | 'available'>;

/**
 * The offline test models when CHAT_MODEL=scripted in development or tests; otherwise the
 * registry, with the providers set up here (possibly none).
 */
export function modelChoices(env: Cloudflare.Env): ModelChoices {
  if (env.CHAT_MODEL === 'scripted') {
    if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'test') {
      // A misconfiguration, never the caller's fault: logged as a 500.
      throw new Error('CHAT_MODEL=scripted is refused outside development and tests');
    }
    return { models: SCRIPTED_MODELS, available: new Set<ProviderId>(['scripted']) };
  }
  return { models: MODELS, available: configuredProviders(env) };
}

/**
 * The models to route between and how to call each (modelChoices). A deployment with no
 * provider set up can't chat, and says so.
 */
export function modelCatalog(env: Cloudflare.Env): ModelCatalog {
  const { models, available } = modelChoices(env);
  if (available.has('scripted')) {
    return {
      models,
      available,
      adapter: (entry, purpose) =>
        scriptedModel({
          role: purpose,
          model: entry.model,
          contextTokens: requestTokenLimit(entry),
          outputTokens: answerReserve(entry, purpose),
        }),
    };
  }
  if (available.size === 0) {
    throw new AppError('provider_unavailable', 'No AI model is set up on this server yet.');
  }
  return {
    models,
    available,
    adapter(entry, purpose) {
      const model = chatModelFor(entry, env, purpose);
      if (!model) throw new Error(`${entry.id} was routed to, but its provider is not set up`);
      return model;
    },
  };
}

/**
 * The limits of the available model with the most room for a prompt: a message that can't fit
 * there can't be answered at all, so it is refused before it is saved.
 */
export function largestLimits(catalog: ModelCatalog): ContextLimits | undefined {
  let largest: ContextLimits | undefined;
  for (const entry of catalog.models) {
    if (!catalog.available.has(entry.provider)) continue;
    const limits = {
      contextTokens: requestTokenLimit(entry),
      outputTokens: answerReserve(entry, 'chat'),
    };
    if (!largest || promptRoom(limits) > promptRoom(largest)) largest = limits;
  }
  return largest;
}

/** Whether `id` is a choice a user may save: `auto` (the router decides), or a known model. */
export function isModelChoice(env: Cloudflare.Env, id: string): boolean {
  return id === AUTO_MODEL || modelChoices(env).models.some((entry) => entry.id === id);
}
