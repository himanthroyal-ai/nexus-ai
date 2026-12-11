import { describe, expect, it } from 'vitest';
import { formatDuration, modelLabel, savedErrorText } from '@/lib/chat/labels';

describe('modelLabel', () => {
  it('shows the short model name and who runs it', () => {
    expect(modelLabel('groq:openai/gpt-oss-120b', 'groq')).toBe('gpt-oss-120b · Groq');
    expect(modelLabel('openai/gpt-oss-20b', 'someone')).toBe('gpt-oss-20b · someone');
    expect(modelLabel('gpt-oss-120b', null)).toBe('gpt-oss-120b');
  });

  it('names the offline test model, and nothing when the model is unknown', () => {
    expect(modelLabel('scripted:echo', 'scripted')).toBe('Offline test model');
    expect(modelLabel(null, 'groq')).toBeNull();
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0 ms'],
    [850, '850 ms'],
    [999.4, '999 ms'],
    [999.6, '1.0 s'],
    [2_449, '2.4 s'],
    [9_940, '9.9 s'],
    [9_960, '10 s'],
    [14_200, '14 s'],
  ])('%d ms reads "%s"', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('savedErrorText', () => {
  it('explains the saved error code in plain words', () => {
    expect(savedErrorText('provider_unavailable')).toBe(
      'The AI model was unavailable, so this answer failed.',
    );
    expect(savedErrorText('payload_too_large')).toBe(
      'The conversation was too long for the model.',
    );
    expect(savedErrorText('rate_limited')).toBe(savedErrorText('quota_exhausted'));
    expect(savedErrorText('something_new')).toBe('This answer failed.');
    expect(savedErrorText(null)).toBe('This answer failed.');
  });
});
