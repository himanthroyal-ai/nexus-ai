import { AUTO_MODEL, RESPONSE_STYLES, type ModelOption } from '@nexus/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  currentZoneName,
  defaultModelChoices,
  deviceTimeZone,
  languageChoices,
  languageLabel,
  MATCH_MESSAGE_LANGUAGE,
  STYLE_CHOICES,
  timeZoneChoices,
  trainingOptInNote,
  trainingOptInPatch,
} from '@/lib/settings';

const model = (id: string, extra: Partial<ModelOption> = {}): ModelOption => ({
  id,
  name: id.split(':')[1] ?? id,
  provider: id.split(':')[0] ?? id,
  providerName: 'Groq',
  contextWindow: 131_072,
  vision: false,
  mayTrain: false,
  status: 'ready',
  availableAt: null,
  answersLeft: null,
  blocked: null,
  ...extra,
});
const GROQ = model('groq:openai/gpt-oss-120b');
const GEMINI = model('gemini:gemini-2.5-flash', {
  providerName: 'Google',
  mayTrain: true,
  blocked: 'no_consent',
});

describe('languages', () => {
  it('names a language in English, and in itself when that differs', () => {
    expect(languageLabel('hi')).toBe('Hindi (हिन्दी)');
    expect(languageLabel('en')).toBe('English');
    expect(languageLabel('pt-BR')).toBe('Brazilian Portuguese (português (Brasil))');
    expect(languageLabel('zz-Unknown')).toBe('zz-Unknown');
  });

  it('offers "Match my message" first, then languages A to Z', () => {
    const choices = languageChoices(MATCH_MESSAGE_LANGUAGE);
    expect(choices[0]).toEqual({ value: 'und', label: 'Match my message' });
    const labels = choices.slice(1).map((choice) => choice.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'en')));
    expect(choices.map((choice) => choice.value)).toEqual(
      expect.arrayContaining(['en', 'hi', 'te', 'ta', 'pt-BR']),
    );
  });

  it('keeps a saved language that is not offered, once', () => {
    expect(languageChoices('fi').filter((choice) => choice.value === 'fi')).toHaveLength(1);
    expect(languageChoices('HI').filter((choice) => choice.value.toLowerCase() === 'hi')).toEqual([
      { value: 'hi', label: 'Hindi (हिन्दी)' },
    ]);
  });
});

describe('answer length', () => {
  it('offers exactly the styles the API takes', () => {
    expect(STYLE_CHOICES.map((style) => style.value).sort()).toEqual([...RESPONSE_STYLES].sort());
  });
});

describe('time zones', () => {
  it('lists zones A to Z, with UTC and the saved zone, and spaces for underscores', () => {
    const choices = timeZoneChoices('Etc/GMT+5');
    const values = choices.map((choice) => choice.value);
    expect(values).toContain('UTC');
    expect(values).toContain('Asia/Kolkata');
    expect(values.filter((value) => value === 'Etc/GMT+5')).toHaveLength(1);
    expect(values).toEqual([...values].sort((a, b) => a.localeCompare(b, 'en')));
    expect(choices.find((choice) => choice.value === 'America/New_York')?.label).toBe(
      'America/New York',
    );
  });

  it('uses the current names of renamed zones, like Asia/Kolkata for Asia/Calcutta', () => {
    const values = timeZoneChoices(null).map((choice) => choice.value);
    for (const [old, now] of [
      ['Asia/Calcutta', 'Asia/Kolkata'],
      ['Europe/Kiev', 'Europe/Kyiv'],
      ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
    ] as const) {
      expect(currentZoneName(old)).toBe(now);
      expect(values).toContain(now);
      expect(values).not.toContain(old);
    }
    expect(currentZoneName('Asia/Tokyo')).toBe('Asia/Tokyo');
    // A zone saved under its old name is still there, so the form shows what is saved.
    expect(timeZoneChoices('Asia/Calcutta').map((choice) => choice.value)).toContain(
      'Asia/Calcutta',
    );
  });

  it('still offers UTC and the saved zone where the list is unavailable', () => {
    const spy = vi.spyOn(Intl, 'supportedValuesOf').mockImplementation(() => {
      throw new RangeError('unsupported');
    });
    expect(timeZoneChoices('Asia/Kolkata').map((choice) => choice.value)).toEqual([
      'Asia/Kolkata',
      'UTC',
    ]);
    expect(timeZoneChoices(null).map((choice) => choice.value)).toEqual(['UTC']);
    spy.mockRestore();
  });

  it('reads this device’s zone, or nothing when it is not a zone name', () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions');
    const zone = (timeZone: string) => {
      spy.mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone });
    };
    zone('Europe/Paris');
    expect(deviceTimeZone()).toBe('Europe/Paris');
    zone('Asia/Calcutta');
    expect(deviceTimeZone()).toBe('Asia/Kolkata');
    zone('not a zone');
    expect(deviceTimeZone()).toBeNull();
    spy.mockRestore();
  });
});

describe('default model', () => {
  it('offers Auto, then each model; one the user may not choose is shown, with why', () => {
    expect(defaultModelChoices([GROQ, GEMINI], AUTO_MODEL)).toEqual([
      { value: 'auto', label: 'Auto (recommended)' },
      { value: GROQ.id, label: 'openai/gpt-oss-120b · Groq' },
      {
        value: GEMINI.id,
        label: 'gemini-2.5-flash · Google (May train on chats; you haven’t opted in)',
        disabled: true,
      },
    ]);
  });

  it('keeps the saved choice selectable, even when it is blocked or no longer offered', () => {
    expect(defaultModelChoices([GEMINI], GEMINI.id)[1]?.disabled).toBeUndefined();
    const gone = defaultModelChoices([GROQ], 'groq:old-model');
    expect(gone.at(-1)).toMatchObject({ value: 'groq:old-model' });
    expect(gone.at(-1)?.label).toMatch(/\(not offered now\)$/u);
  });

  it('shows only the saved choice before the list has loaded', () => {
    expect(defaultModelChoices(null, AUTO_MODEL)).toEqual([
      { value: 'auto', label: 'Auto (recommended)' },
    ]);
    expect(defaultModelChoices(null, GROQ.id)).toHaveLength(1);
    expect(defaultModelChoices(null, GROQ.id)[0]?.value).toBe(GROQ.id);
  });
});

describe('the opt-in to providers that may train on chats', () => {
  it('says when it can change nothing: no such model, or none offered in the region', () => {
    expect(trainingOptInNote([GROQ])).toBe('none');
    expect(trainingOptInNote([GROQ, { ...GEMINI, blocked: 'region' }])).toBe('region');
    expect(trainingOptInNote([GROQ, GEMINI])).toBeNull();
    expect(trainingOptInNote([{ ...GEMINI, blocked: null }])).toBeNull();
  });

  it('turning it off sends a default model that may train back to Auto', () => {
    const models = [GROQ, { ...GEMINI, blocked: null }];
    expect(trainingOptInPatch(false, GEMINI.id, models)).toEqual({
      allowTrainingProviders: false,
      defaultModel: 'auto',
    });
    expect(trainingOptInPatch(false, GROQ.id, models)).toEqual({ allowTrainingProviders: false });
    expect(trainingOptInPatch(true, GEMINI.id, models)).toEqual({ allowTrainingProviders: true });
  });
});
