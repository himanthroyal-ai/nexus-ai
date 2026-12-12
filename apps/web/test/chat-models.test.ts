import type { ModelOption } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import { availabilityText, choiceLabel, contextSize } from '@/lib/chat/models';

const INDIA = { locale: 'en-GB', timeZone: 'Asia/Kolkata' };
const NOW = new Date('2026-12-12T20:00:00.000Z');

function option(fields: Partial<ModelOption> = {}): ModelOption {
  return {
    id: 'groq:openai/gpt-oss-120b',
    name: 'gpt-oss-120b',
    provider: 'groq',
    providerName: 'Groq',
    contextWindow: 131_072,
    vision: false,
    mayTrain: false,
    status: 'ready',
    availableAt: null,
    answersLeft: 80,
    blocked: null,
    ...fields,
  };
}

describe('choiceLabel', () => {
  it('names Auto, or the chosen model and who runs it', () => {
    const scripted = option({
      id: 'scripted:scripted-chat',
      name: 'Scripted chat',
      provider: 'scripted',
      providerName: 'Offline test model',
    });
    expect(choiceLabel('auto', null)).toBe('Auto');
    expect(choiceLabel('scripted:scripted-chat', [scripted])).toBe(
      'Scripted chat · Offline test model',
    );
  });

  it('names a model before the list has loaded, from the registry or its id', () => {
    expect(choiceLabel('workers-ai:@cf/openai/gpt-oss-20b', null)).toBe('gpt-oss-20b · Cloudflare');
    expect(choiceLabel('groq:openai/gpt-oss-safeguard-20b', [])).toBe(
      'gpt-oss-safeguard-20b · Groq',
    );
    expect(choiceLabel('mystery', null)).toBe('mystery');
  });
});

describe('contextSize', () => {
  it.each([
    [131_072, '131K'],
    [128_000, '128K'],
    [4_096, '4K'],
    [300, '1K'],
    [1_048_576, '1M'],
    [1_500_000, '1.5M'],
  ])('%d tokens read "%s"', (tokens, text) => {
    expect(contextSize(tokens)).toBe(text);
  });
});

describe('availabilityText', () => {
  it('says why a model cannot be chosen first', () => {
    expect(availabilityText(option({ blocked: 'no_consent', status: 'limited' }), NOW)).toBe(
      'May train on chats; you haven’t opted in',
    );
    expect(availabilityText(option({ blocked: 'region' }), NOW)).toBe('Not offered in your region');
  });

  it('says when a limited model is back, and that a failing one isn’t answering', () => {
    const limited = option({ status: 'limited', availableAt: '2026-12-13T00:00:00.000Z' });
    expect(availabilityText(limited, NOW, INDIA)).toBe('Back at 5:30');
    expect(availabilityText(option({ status: 'limited' }), NOW)).toBe('Limit reached for now');
    expect(availabilityText(option({ status: 'unavailable' }), NOW)).toBe(
      'Not answering right now',
    );
  });

  it('says about how many answers are left today, when the limits are known', () => {
    expect(availabilityText(option({ answersLeft: 1_234 }), NOW, INDIA)).toBe(
      '~1,234 answers left today',
    );
    expect(availabilityText(option({ answersLeft: 1 }), NOW)).toBe('~1 answer left today');
    expect(availabilityText(option({ answersLeft: 0 }), NOW)).toBe('Almost used up today');
    expect(availabilityText(option({ answersLeft: null }), NOW)).toBeNull();
  });
});
