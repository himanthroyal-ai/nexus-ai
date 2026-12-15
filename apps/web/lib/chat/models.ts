import { AUTO_MODEL, type ModelBlock, type ModelOption } from '@nexus/shared';
import { whenText, type TimeOptions } from '@/lib/time';
import { modelLabel } from './labels';

/** What the model picker's button says: "Auto", or the chosen model and who runs it. */
export function choiceLabel(choice: string, models: readonly ModelOption[] | null): string {
  if (choice === AUTO_MODEL) return 'Auto';
  const listed = models?.find((model) => model.id === choice);
  if (listed) return `${listed.name} · ${listed.providerName}`;
  const colon = choice.indexOf(':');
  return modelLabel(choice, colon === -1 ? null : choice.slice(0, colon)) ?? choice;
}

/** How much a model reads at once, prompt and answer together: "131K", "1M". */
export function contextSize(tokens: number): string {
  if (tokens >= 1_000_000) return `${String(Math.round(tokens / 100_000) / 10)}M`;
  return `${String(Math.max(1, Math.round(tokens / 1_000)))}K`;
}

/** Why the user can't choose a model, in a few words. */
export const BLOCKED_TEXT: Record<ModelBlock, string> = {
  no_consent: 'May train on chats; you haven’t opted in',
  region: 'Not offered in your region',
  switched_off: 'Switched off by the administrator',
};

/**
 * How a model stands, in a few words: why it can't be chosen, when a limited model is back,
 * that it isn't answering, or about how much of its free quota is left today. Null when there's
 * nothing to say: its limits are unknown, or it has none.
 */
export function availabilityText(
  option: ModelOption,
  now: Date,
  time: TimeOptions = {},
): string | null {
  if (option.blocked !== null) return BLOCKED_TEXT[option.blocked];
  switch (option.status) {
    case 'unavailable':
      return 'Not answering right now';
    case 'limited':
      return option.availableAt === null
        ? 'Limit reached for now'
        : `Back ${whenText(option.availableAt, now, time)}`;
    case 'ready': {
      const left = option.answersLeft;
      if (left === null) return null;
      if (left === 0) return 'Almost used up today';
      return `~${left.toLocaleString(time.locale)} ${left === 1 ? 'answer' : 'answers'} left today`;
    }
  }
}
