import { describe, expect, it } from 'vitest';
import {
  fallbackText,
  formatDuration,
  modelInSentence,
  modelLabel,
  savedErrorText,
} from '@/lib/chat/labels';

describe('modelLabel', () => {
  it('names a registry model and who runs it', () => {
    expect(modelLabel('groq:openai/gpt-oss-120b', 'groq')).toBe('gpt-oss-120b · Groq');
    expect(modelLabel('workers-ai:@cf/openai/gpt-oss-20b', 'workers-ai')).toBe(
      'gpt-oss-20b · Cloudflare',
    );
    expect(modelLabel('gemini:gemini-4-hydrogen', 'gemini')).toBe('Gemini 4 Hydrogen · Google');
    expect(modelLabel('ollama:qwen3.5:4b', 'ollama')).toBe('Qwen 3.5 4B · Ollama');
  });

  it('names a model that has left the registry from its id', () => {
    expect(modelLabel('groq:openai/gpt-oss-safeguard-20b', 'groq')).toBe(
      'gpt-oss-safeguard-20b · Groq',
    );
    expect(modelLabel('ollama:llama3.2:3b', 'ollama')).toBe('llama3.2:3b · Ollama');
    expect(modelLabel('openai/gpt-oss-20b', 'someone')).toBe('gpt-oss-20b · someone');
    expect(modelLabel('gpt-oss-120b', null)).toBe('gpt-oss-120b');
  });

  it('names the offline test model, and nothing when the model is unknown', () => {
    expect(modelLabel('scripted:echo', 'scripted')).toBe('Offline test model');
    expect(modelLabel(null, 'groq')).toBeNull();
  });
});

describe('modelInSentence', () => {
  it('names a model and who runs it, as a sentence would', () => {
    expect(modelInSentence('groq:openai/gpt-oss-120b')).toBe('gpt-oss-120b on Groq');
    expect(modelInSentence('gemini:gemini-4-hydrogen')).toBe('Gemini 4 Hydrogen on Google');
    expect(modelInSentence('groq:openai/gpt-oss-safeguard-20b')).toBe(
      'gpt-oss-safeguard-20b on Groq',
    );
    expect(modelInSentence('scripted:scripted-chat')).toBe('the offline model scripted-chat');
    expect(modelInSentence('gpt-oss-120b')).toBe('gpt-oss-120b');
  });
});

describe('fallbackText', () => {
  const GROQ_120B = 'groq:openai/gpt-oss-120b';
  const CLOUDFLARE_120B = 'workers-ai:@cf/openai/gpt-oss-120b';

  it('says which model was passed over, why, and which wrote the answer', () => {
    expect(fallbackText({ from: GROQ_120B, reason: 'rate_limited' }, CLOUDFLARE_120B)).toBe(
      'gpt-oss-120b on Groq was busy, so the same model on Cloudflare answered.',
    );
    expect(
      fallbackText({ from: 'gemini:gemini-4-hydrogen', reason: 'no_consent' }, GROQ_120B),
    ).toBe(
      'Gemini 4 Hydrogen on Google may train on chats, and you haven’t opted in, so ' +
        'gpt-oss-120b on Groq answered.',
    );
    expect(
      fallbackText({ from: 'ollama:qwen3.5:4b', reason: 'too_long' }, 'groq:openai/gpt-oss-20b'),
    ).toBe(
      'Qwen 3.5 4B on Ollama couldn’t take a conversation this long, so gpt-oss-20b on Groq ' +
        'answered.',
    );
  });

  it('speaks of an answer still being written, or of a model it does not know', () => {
    expect(fallbackText({ from: GROQ_120B, reason: 'timeout' }, CLOUDFLARE_120B, true)).toBe(
      'gpt-oss-120b on Groq took too long, so the same model on Cloudflare is answering.',
    );
    expect(fallbackText({ from: GROQ_120B, reason: 'unavailable' }, null)).toBe(
      'gpt-oss-120b on Groq was unavailable, so another model answered.',
    );
    expect(
      fallbackText(
        { from: 'scripted:scripted-chat', reason: 'unavailable' },
        'scripted:scripted-fast',
      ),
    ).toBe(
      'The offline model scripted-chat was unavailable, so the offline model scripted-fast answered.',
    );
  });

  it.each([
    ['unsupported', 'can’t do what this message needs'],
    ['region', 'isn’t offered in your region'],
    ['private_context', 'isn’t used with your memories or files'],
  ] as const)('explains %s', (reason, words) => {
    expect(fallbackText({ from: GROQ_120B, reason }, CLOUDFLARE_120B)).toContain(words);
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
