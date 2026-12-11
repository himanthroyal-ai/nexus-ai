import { describe, expect, it } from 'vitest';
import { ChatModelError, isChatModelError, modelId } from '../src/chat-model';

describe('ChatModelError', () => {
  it.each([
    ['rate_limited', true],
    ['unavailable', true],
    ['timeout', true],
    ['bad_response', true],
    ['invalid_request', false],
    ['unauthorized', false],
    ['cancelled', false],
  ] as const)('marks %s as retryable: %s', (code, retryable) => {
    expect(new ChatModelError(code, 'x').retryable).toBe(retryable);
  });

  it('keeps the status, wait, provider code and cause', () => {
    const cause = new Error('socket closed');
    const error = new ChatModelError('rate_limited', 'Slow down', {
      status: 429,
      retryAfterMs: 2_000,
      providerCode: 'rate_limit_exceeded',
      cause,
    });
    expect(error).toMatchObject({
      name: 'ChatModelError',
      message: 'Slow down',
      status: 429,
      retryAfterMs: 2_000,
      providerCode: 'rate_limit_exceeded',
      cause,
    });
    expect(isChatModelError(error)).toBe(true);
    expect(isChatModelError(new Error('x'))).toBe(false);
    expect(new ChatModelError('timeout', 'x').cause).toBeUndefined();
  });
});

describe('modelId', () => {
  it('joins provider and model as the registry does', () => {
    expect(modelId({ provider: 'groq', model: 'openai/gpt-oss-120b' })).toBe(
      'groq:openai/gpt-oss-120b',
    );
  });
});
