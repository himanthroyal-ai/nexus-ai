import { AUTO_MODEL, TimezoneSchema, type ModelOption, type Preferences } from '@nexus/shared';
import { BLOCKED_TEXT, choiceLabel } from './chat/models';

/** "Match my message": BCP 47's "undetermined", the default answer language. */
export const MATCH_MESSAGE_LANGUAGE = 'und';

/** Languages offered for answers, after "Match my message": India's main ones, then others. */
const LANGUAGES = [
  'en',
  'hi',
  'bn',
  'te',
  'mr',
  'ta',
  'ur',
  'gu',
  'kn',
  'ml',
  'pa',
  'or',
  'ar',
  'zh',
  'nl',
  'fr',
  'de',
  'id',
  'it',
  'ja',
  'ko',
  'pl',
  'pt-BR',
  'pt-PT',
  'ru',
  'es',
  'sw',
  'th',
  'tr',
  'uk',
  'vi',
] as const;

export interface Choice {
  readonly value: string;
  readonly label: string;
  /** Shown but not choosable; the reason is in the label. */
  readonly disabled?: boolean;
}

/** A language's English name, with its own name when that differs: "Hindi (हिन्दी)". */
export function languageLabel(tag: string): string {
  const english = displayName(tag, 'en');
  const own = displayName(tag, tag);
  if (english === undefined) return tag;
  return own === undefined || own.toLowerCase() === english.toLowerCase()
    ? english
    : `${english} (${own})`;
}

function displayName(tag: string, locale: string): string | undefined {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' }).of(tag);
    return name === undefined || name === tag ? undefined : name;
  } catch {
    return undefined;
  }
}

/** "Match my message", then the offered languages; a saved tag not offered is kept. */
export function languageChoices(current: string): Choice[] {
  const tags: string[] = [...LANGUAGES];
  const saved = current.toLowerCase() === MATCH_MESSAGE_LANGUAGE ? undefined : current;
  if (saved !== undefined && !tags.some((tag) => tag.toLowerCase() === saved.toLowerCase())) {
    tags.push(saved);
  }
  const named = tags
    .map((tag) => ({ value: tag, label: languageLabel(tag) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en'));
  return [{ value: MATCH_MESSAGE_LANGUAGE, label: 'Match my message' }, ...named];
}

export const STYLE_CHOICES: readonly {
  readonly value: Preferences['responseStyle'];
  readonly title: string;
  readonly description: string;
}[] = [
  {
    value: 'balanced',
    title: 'Balanced',
    description: 'The answer first, then the detail that matters.',
  },
  {
    value: 'concise',
    title: 'Concise',
    description: 'Short answers: a few sentences or a compact list, unless you ask for more.',
  },
  {
    value: 'detailed',
    title: 'Detailed',
    description: 'Thorough answers, with reasoning, edge cases and examples.',
  },
];

/** This device's time zone, by its current name, if it is one the API accepts. */
export function deviceTimeZone(): string | null {
  try {
    const zone = currentZoneName(Intl.DateTimeFormat().resolvedOptions().timeZone);
    return TimezoneSchema.safeParse(zone).success ? zone : null;
  } catch {
    return null;
  }
}

/**
 * Zones that ICU's list still gives by their old names (CLDR keeps them for stability), with
 * the names the IANA database uses now. Both name the same zone.
 */
const RENAMED_ZONES: Readonly<Record<string, string>> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Godthab': 'America/Nuuk',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/** The current name of a zone: Asia/Kolkata for Asia/Calcutta. */
export function currentZoneName(zone: string): string {
  return RENAMED_ZONES[zone] ?? zone;
}

/**
 * Time zones to choose from, A to Z, by their current names, with UTC and the saved zone always
 * among them. A zone saved under its old name stays as saved.
 */
export function timeZoneChoices(current: string | null): Choice[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone').map(currentZoneName);
  } catch {
    zones = [];
  }
  const all = new Set([...zones, 'UTC', ...(current ? [current] : [])]);
  return [...all]
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }));
}

/**
 * The default model's choices: Auto, then the models, with those the user may not choose shown
 * with the reason. A saved model that is no longer offered stays, marked, until they change it.
 * Before the list has loaded (`null`), only the saved choice.
 */
export function defaultModelChoices(
  models: readonly ModelOption[] | null,
  current: string,
): Choice[] {
  const auto: Choice = { value: AUTO_MODEL, label: 'Auto (recommended)' };
  if (models === null) {
    return [current === AUTO_MODEL ? auto : { value: current, label: choiceLabel(current, null) }];
  }
  const choices: Choice[] = [auto];
  for (const model of models) {
    const blocked = model.blocked === null ? '' : ` (${BLOCKED_TEXT[model.blocked]})`;
    choices.push({
      value: model.id,
      label: `${model.name} · ${model.providerName}${blocked}`,
      ...(model.blocked !== null && model.id !== current && { disabled: true }),
    });
  }
  if (current !== AUTO_MODEL && !models.some((model) => model.id === current)) {
    choices.push({ value: current, label: `${choiceLabel(current, models)} (not offered now)` });
  }
  return choices;
}

/**
 * What the opt-in to providers that may train on chats can do now: `region` where they are not
 * offered (the EEA, the UK and Switzerland), `none` when no such model is set up.
 */
export function trainingOptInNote(models: readonly ModelOption[]): 'region' | 'none' | null {
  const training = models.filter((model) => model.mayTrain);
  if (training.length === 0) return 'none';
  return training.every((model) => model.blocked === 'region') ? 'region' : null;
}

/**
 * Turning the opt-in off: a default model that may train on chats goes back to Auto in the
 * same change, so new chats never start on a model the user may no longer use.
 */
export function trainingOptInPatch(
  allow: boolean,
  defaultModel: string,
  models: readonly ModelOption[],
): Partial<Preferences> {
  const trains = models.some((model) => model.id === defaultModel && model.mayTrain);
  return !allow && trains
    ? { allowTrainingProviders: false, defaultModel: AUTO_MODEL }
    : { allowTrainingProviders: allow };
}
