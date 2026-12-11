import { describe, expect, it } from 'vitest';
import { AppError, INTERNAL_ERROR_MESSAGE, isAppError, toErrorEnvelope } from '../src/errors';

describe('AppError', () => {
  it('derives HTTP status and retryability from the code', () => {
    const notFound = new AppError('not_found', 'Conversation not found');
    expect(notFound.status).toBe(404);
    expect(notFound.retryable).toBe(false);

    const exhausted = new AppError('quota_exhausted', 'Daily capacity reached');
    expect(exhausted.status).toBe(429);
    expect(exhausted.retryable).toBe(true);
  });

  it('allows overriding retryability and keeps the cause', () => {
    const cause = new Error('upstream');
    const error = new AppError('internal', 'Failed', { cause, retryable: false });
    expect(error.retryable).toBe(false);
    expect(error.cause).toBe(cause);
    expect(isAppError(error)).toBe(true);
    expect(isAppError(cause)).toBe(false);
  });
});

describe('toErrorEnvelope', () => {
  it('exposes AppError details', () => {
    expect(toErrorEnvelope(new AppError('forbidden', 'Not allowed'), 't1')).toEqual({
      status: 403,
      body: {
        error: { code: 'forbidden', message: 'Not allowed', traceId: 't1', retryable: false },
      },
    });
  });

  it('hides details of unexpected errors', () => {
    const result = toErrorEnvelope(new Error('db password is hunter2'), 't2');
    expect(result.status).toBe(500);
    expect(result.body.error.message).toBe(INTERNAL_ERROR_MESSAGE);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('handles non-Error throwables', () => {
    expect(toErrorEnvelope('a string', 't3').body.error.code).toBe('internal');
  });
});
