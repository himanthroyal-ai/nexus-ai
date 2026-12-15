import { answersPerDay, PROVIDERS, trainingTierAllowedIn, type ModelInfo } from '@nexus/core';
import type { ModelBlock, ModelOption, ModelStatus } from '@nexus/shared';
import type { ModelChoices } from '../providers';
import type { HealthSnapshot } from './health';

/** What the options depend on besides the models' state: who asks, from where, and when. */
export interface PickerContext {
  /** The user opted in to providers that may train on prompts (`allow_training_providers`). */
  readonly trainingConsent: boolean;
  /** Where the request came from (Cloudflare's country); unknown in local runs. */
  readonly country: string | undefined;
  readonly now: number;
  /** The models an administrator has switched off (model_switches). */
  readonly switchedOff?: ReadonlySet<string> | undefined;
}

/**
 * The models a user can choose from, in the registry's order (ARCHITECTURE §7): each one whose
 * provider is set up here, with its health and quota now. A provider that may train on prompts
 * (Gemini) is listed but blocked without the user's opt-in, or where it isn't offered (ADR-016).
 */
export function modelOptions(
  choices: ModelChoices,
  snapshot: Pick<HealthSnapshot, 'health' | 'quota'>,
  context: PickerContext,
): ModelOption[] {
  return choices.models
    .filter((model) => choices.available.has(model.provider))
    .map((model) => modelOption(model, snapshot, context));
}

function modelOption(
  model: ModelInfo,
  snapshot: Pick<HealthSnapshot, 'health' | 'quota'>,
  context: PickerContext,
): ModelOption {
  const provider = PROVIDERS[model.provider];
  const mayTrain = provider.dataPolicy === 'may_train_free_tier';
  const quota = snapshot.quota.get(model.id);
  const until =
    quota?.exhaustedUntil !== undefined && quota.exhaustedUntil > context.now
      ? quota.exhaustedUntil
      : undefined;
  // A breaker letting a test call through (half open) answers as usual.
  const status: ModelStatus =
    snapshot.health.get(model.id)?.breaker === 'open'
      ? 'unavailable'
      : until === undefined
        ? 'ready'
        : 'limited';
  const perDay = answersPerDay(model);
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    providerName: provider.name,
    contextWindow: model.contextWindow,
    vision: model.capabilities.includes('vision'),
    mayTrain,
    status,
    availableAt: status === 'limited' && until !== undefined ? new Date(until).toISOString() : null,
    answersLeft: perDay === undefined ? null : Math.floor(perDay * (quota?.headroom ?? 1)),
    blocked: context.switchedOff?.has(model.id)
      ? 'switched_off'
      : mayTrain
        ? blockOf(context)
        : null,
  };
}

function blockOf(context: PickerContext): ModelBlock | null {
  if (!context.trainingConsent) return 'no_consent';
  if (!trainingTierAllowedIn(context.country)) return 'region';
  return null;
}
