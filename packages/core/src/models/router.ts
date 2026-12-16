/**
 * The model router (ARCHITECTURE §7): for each request, which registry models may serve it and
 * in what order to try them. Pure: the caller supplies what it knows about providers, health,
 * quota and the user, so every route can be tested.
 */
import { promptRoom } from '../conversation/context';
import {
  MODELS,
  PROVIDERS,
  requestTokenLimit,
  SIDE_TASK_ANSWER_TOKENS,
  type Capability,
  type ModelInfo,
  type ModelTier,
  type ProviderId,
} from './registry';

/** What a request is mostly about, by heuristics (no extra model call). */
export type TaskClass = 'chat' | 'code' | 'long-document' | 'research' | 'vision' | 'side';

/** A prompt this long is a long-document task: models that can hold it all do better. */
export const LONG_PROMPT_TOKENS = 6_000;

export interface ClassifyInput {
  /** `side` for titles, summaries and other work around an answer. */
  readonly purpose: 'chat' | 'side';
  /** The message being answered. */
  readonly text: string;
  /** The whole prompt the request would like to send, estimated. */
  readonly promptTokens: number;
  /** Capabilities the request can't do without, e.g. `vision` for an attached image. */
  readonly needs?: readonly Capability[];
  /** The user asked for web research (Phase 8). */
  readonly webSearch?: boolean;
}

/** Words that, two or more together, suggest a programming question. */
const CODE_WORDS =
  /\b(function|class|method|variable|const|let|def|import|return|async|await|regex|compile[rd]?|syntax|stack ?trace|exception|null ?pointer|typescript|javascript|python|rust|java|golang|kotlin|swift|c\+\+|c#|sql|json|yaml|html|css|bash|shell|git|docker|npm|pnpm|api|endpoint|bug|debug(?:ging)?|refactor|unit tests?)\b/gi;
const RESEARCH_WORDS = /\b(research|sources|citations?|cite|look up|latest news)\b/i;

export function classifyTask(input: ClassifyInput): TaskClass {
  if (input.purpose === 'side') return 'side';
  if (input.needs?.includes('vision')) return 'vision';
  if (input.promptTokens >= LONG_PROMPT_TOKENS) return 'long-document';
  if (input.webSearch) return 'research';
  if (input.text.includes('```')) return 'code';
  const codeWords = new Set(
    Array.from(input.text.matchAll(CODE_WORDS), (match) => match[0].toLowerCase()),
  );
  if (codeWords.size >= 2) return 'code';
  if (RESEARCH_WORDS.test(input.text)) return 'research';
  return 'chat';
}

/**
 * How well each tier suits each task, from 0 to 1. Side tasks want the cheapest model; hard
 * work wants the strongest.
 */
export const TIER_FIT: Readonly<Record<TaskClass, Readonly<Record<ModelTier, number>>>> = {
  chat: { fast: 0.7, balanced: 0.9, reasoning: 1 },
  code: { fast: 0.5, balanced: 0.8, reasoning: 1 },
  'long-document': { fast: 0.6, balanced: 0.9, reasoning: 1 },
  research: { fast: 0.5, balanced: 0.8, reasoning: 1 },
  vision: { fast: 0.7, balanced: 1, reasoning: 1 },
  side: { fast: 1, balanced: 0.6, reasoning: 0.4 },
};

/** The scoring weights (ARCHITECTURE §7). Configuration, tuned in Phase 12 from measurements. */
export const ROUTE_WEIGHTS = { quota: 0.4, success: 0.3, latency: 0.2, quality: 0.1 } as const;

/**
 * A model with at least this share of its daily allowance left scores as if it had all of it.
 * Quota steers answers away from a model only once it runs low; otherwise consecutive answers
 * would change provider over small differences. At 0.5, answers left Groq for Workers AI with
 * 40% of Groq's day still left, and were 4.6 times slower there (Phase 12, task 6); at 0.2
 * they stay until about 16% is left, with the health measured then.
 */
export const AMPLE_HEADROOM = 0.2;

/**
 * Even with consent, a provider that may train on prompts ranks a little lower, so it serves
 * mostly as extra capacity and for prompts too long for the others.
 */
export const TRAINING_TIER_PREFERENCE = 0.9;

/**
 * After the first choice, models of its family (ADR-017) get this much more score, so a
 * fallback usually answers in the same way, unless it is much worse placed (e.g. it can hold
 * far less of a long prompt).
 */
export const FAMILY_BONUS = 1.25;

/** A latency this long or longer counts as the slowest. */
const SLOW_LATENCY_MS = 10_000;

/**
 * Where a provider whose free tier may train on prompts can't be used: Gemini's terms serve
 * the EEA, Switzerland and the UK only through paid services (FREE_TIER_MATRIX §2.1). The EU's
 * outermost regions and the UK's dependencies are listed too, to be safe.
 */
const TRAINING_TIER_BLOCKED: ReadonlySet<string> = new Set([
  // The European Union
  ...'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '),
  // EU outermost regions and Åland, which have their own codes
  ...'GF GP MQ RE YT MF AX'.split(' '),
  // The rest of the EEA
  ...'IS LI NO'.split(' '),
  // Switzerland, and the UK with its Crown Dependencies and Gibraltar
  ...'CH GB JE GG IM GI'.split(' '),
]);

/**
 * Whether a training-tier provider may serve a request from this country (Cloudflare's
 * `request.cf.country`). An unknown country, including Tor (`T1`) and `XX`, is refused.
 */
export function trainingTierAllowedIn(country: string | undefined): boolean {
  if (country === undefined || !/^[A-Z]{2}$/.test(country)) return false;
  if (country === 'XX' || country === 'T1') return false;
  return !TRAINING_TIER_BLOCKED.has(country);
}

/** What the router knows of a model's recent health (its circuit breaker, health.ts). */
export interface ModelHealth {
  /**
   * `open` after repeated failures. `half_open` when this request may be the one probe that
   * tests whether the model has recovered: it then ranks as usual, so the probe happens.
   */
  readonly breaker: 'closed' | 'open' | 'half_open';
  /** Share of recent calls that succeeded, 0 to 1. */
  readonly successRate?: number;
  /** Recent typical time to the first token. */
  readonly latencyMs?: number;
  /**
   * Set when this reading took the breaker's one test call: when its hold ends, which also names
   * it, so a turn that answers with another model can give it back (Phase 12).
   */
  readonly probe?: number;
}

/** What the router knows of a model's free quota (quota.ts). */
export interface ModelQuota {
  /** The share of its daily allowance still unused, 0 to 1. */
  readonly headroom: number;
  /**
   * Until when it can't be used, as epoch milliseconds: a limit is used up, or the provider
   * refused it (a 429).
   */
  readonly exhaustedUntil?: number;
  /** Tokens left in the current minute, where the provider counts them (Groq). */
  readonly tokensLeftThisMinute?: number;
}

export interface RouteRequest extends ClassifyInput {
  /**
   * The prompt tokens that must fit for any answer: the system prompt, the user's instructions
   * and the message, with the request's overhead (contextDemand).
   */
  readonly minimumPromptTokens: number;
  /**
   * Memories, documents, attachments or transcripts are in the prompt. A training-tier
   * provider never receives them (ADR-016).
   */
  readonly privateContext: boolean;
  /** The registry id the user chose, or undefined for Auto. */
  readonly pinned?: string;
}

export interface RouteContext {
  /** Providers set up in this deployment. */
  readonly available: ReadonlySet<ProviderId>;
  /** Provider or model ids switched off by an administrator. */
  readonly disabled?: ReadonlySet<string>;
  /** The user opted in to providers that may train on prompts (`allow_training_providers`). */
  readonly trainingConsent: boolean;
  /** Where the request came from: Cloudflare's `request.cf.country`. */
  readonly country: string | undefined;
  readonly health?: ReadonlyMap<string, ModelHealth>;
  readonly quota?: ReadonlyMap<string, ModelQuota>;
  /** Epoch milliseconds. */
  readonly now: number;
}

/** Why a model can't serve a request. */
export type Exclusion =
  | 'not_configured'
  | 'disabled'
  | 'missing_capability'
  | 'too_small'
  | 'breaker_open'
  | 'exhausted'
  | 'minute_tokens'
  | 'no_consent'
  | 'region'
  | 'private_context';

export interface RoutePlan {
  readonly task: TaskClass;
  /** The models to try, best first. Empty when none may serve the request. */
  readonly models: readonly ModelInfo[];
  /** Every model left out, and why (for logs and notices). */
  readonly excluded: readonly { readonly id: string; readonly reason: Exclusion }[];
  /** When the user's chosen model can't serve this request: which, and why. */
  readonly pinnedUnavailable?: { readonly id: string; readonly reason: Exclusion | 'unknown' };
}

/** Tokens reserved for this request's answer on `model`. */
export function answerReserve(model: ModelInfo, purpose: 'chat' | 'side'): number {
  return purpose === 'side'
    ? Math.min(model.answerTokens, SIDE_TASK_ANSWER_TOKENS)
    : model.answerTokens;
}

/** The most prompt tokens one request to `model` may carry, as buildContext counts them. */
export function modelPromptRoom(model: ModelInfo, purpose: 'chat' | 'side'): number {
  return promptRoom({
    contextTokens: requestTokenLimit(model),
    outputTokens: answerReserve(model, purpose),
  });
}

/** The first rule a model fails for this request, if any. Privacy comes first. */
function exclusion(
  model: ModelInfo,
  request: RouteRequest,
  context: RouteContext,
): Exclusion | undefined {
  const provider = PROVIDERS[model.provider];
  if (provider.dataPolicy === 'may_train_free_tier') {
    if (request.privateContext) return 'private_context';
    if (!context.trainingConsent) return 'no_consent';
    if (!trainingTierAllowedIn(context.country)) return 'region';
  }
  if (!context.available.has(model.provider)) return 'not_configured';
  if (context.disabled?.has(model.provider) || context.disabled?.has(model.id)) return 'disabled';
  if (request.needs?.some((need) => !model.capabilities.includes(need))) {
    return 'missing_capability';
  }
  const room = modelPromptRoom(model, request.purpose);
  if (request.minimumPromptTokens > room) return 'too_small';
  if (context.health?.get(model.id)?.breaker === 'open') return 'breaker_open';
  const quota = context.quota?.get(model.id);
  if (quota) {
    if (quota.exhaustedUntil !== undefined && quota.exhaustedUntil > context.now) {
      return 'exhausted';
    }
    if (quota.headroom <= 0) return 'exhausted';
    const wanted = Math.min(request.promptTokens, room) + answerReserve(model, request.purpose);
    if (quota.tokensLeftThisMinute !== undefined && quota.tokensLeftThisMinute < wanted) {
      return 'minute_tokens';
    }
  }
  return undefined;
}

/**
 * The model's score for this task (ARCHITECTURE §7): tier fit, times how much of the prompt it
 * can hold, times the weighted health, quota, speed and quality. A training-tier provider ranks
 * a little lower.
 */
export function routeScore(
  model: ModelInfo,
  task: TaskClass,
  request: Pick<RouteRequest, 'promptTokens' | 'purpose'>,
  context: Pick<RouteContext, 'health' | 'quota'>,
): number {
  const health = context.health?.get(model.id);
  const quota = context.quota?.get(model.id);
  const room = modelPromptRoom(model, request.purpose);
  const holds = request.promptTokens <= 0 ? 1 : Math.min(1, room / request.promptTokens);
  const latency =
    health?.latencyMs === undefined ? 0.5 : Math.min(1, health.latencyMs / SLOW_LATENCY_MS);
  const training =
    PROVIDERS[model.provider].dataPolicy === 'may_train_free_tier' ? TRAINING_TIER_PREFERENCE : 1;
  return (
    TIER_FIT[task][model.tier] *
    holds *
    training *
    (ROUTE_WEIGHTS.quota * clamp((quota?.headroom ?? 1) / AMPLE_HEADROOM) +
      ROUTE_WEIGHTS.success * clamp(health?.successRate ?? 1) +
      ROUTE_WEIGHTS.latency * (1 - latency) +
      ROUTE_WEIGHTS.quality * model.qualityPrior)
  );
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * The models to try for a request, best first. A pinned model that may serve it goes first,
 * then the same model at other providers (ADR-017), then the rest by score. In Auto, the rest
 * follow by score with a bonus for the first choice's family. Ties keep registry order.
 */
export function routeModels(
  request: RouteRequest,
  context: RouteContext,
  models: readonly ModelInfo[] = MODELS,
): RoutePlan {
  const task = classifyTask(request);
  const excluded: { id: string; reason: Exclusion }[] = [];
  const eligible: { model: ModelInfo; score: number; index: number }[] = [];
  models.forEach((model, index) => {
    const reason = exclusion(model, request, context);
    if (reason) excluded.push({ id: model.id, reason });
    else eligible.push({ model, score: routeScore(model, task, request, context), index });
  });
  eligible.sort((a, b) => b.score - a.score || a.index - b.index);
  const ranked = eligible.map((entry) => entry.model);

  let pinnedUnavailable: RoutePlan['pinnedUnavailable'];
  let first = ranked[0];
  let honoursPin = false;
  if (request.pinned !== undefined && request.purpose === 'chat') {
    const pinned = ranked.find((model) => model.id === request.pinned);
    if (pinned) {
      first = pinned;
      honoursPin = true;
    } else {
      const reason = excluded.find((entry) => entry.id === request.pinned)?.reason ?? 'unknown';
      pinnedUnavailable = { id: request.pinned, reason };
    }
  }
  if (!first) return { task, models: [], excluded, pinnedUnavailable };

  const others = eligible.filter((entry) => entry.model !== first);
  const sameFamily = (entry: { model: ModelInfo }): boolean => entry.model.family === first.family;
  const rest = honoursPin
    ? [...others.filter(sameFamily), ...others.filter((entry) => !sameFamily(entry))]
    : others
        .map((entry) => ({
          ...entry,
          score: sameFamily(entry) ? entry.score * FAMILY_BONUS : entry.score,
        }))
        .sort((a, b) => b.score - a.score || a.index - b.index);
  return {
    task,
    models: [first, ...rest.map((entry) => entry.model)],
    excluded,
    pinnedUnavailable,
  };
}
