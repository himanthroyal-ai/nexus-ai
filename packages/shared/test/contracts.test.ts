import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  ErrorEnvelopeSchema,
  HealthResponseSchema,
  RETRYABLE_ERROR_CODES,
} from '../src';

describe('error contract', () => {
  it('maps every error code to a 4xx/5xx HTTP status', () => {
    for (const code of ERROR_CODES) {
      expect(ERROR_HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(ERROR_HTTP_STATUS[code]).toBeLessThan(600);
    }
  });

  it('never marks client mistakes as retryable', () => {
    const mistakes = [
      'bad_request',
      'unauthorized',
      'forbidden',
      'not_found',
      'unsupported_media_type',
    ] as const;
    for (const code of mistakes) {
      expect(RETRYABLE_ERROR_CODES.has(code)).toBe(false);
    }
  });

  it('validates the error envelope shape', () => {
    const ok = {
      error: { code: 'not_found', message: 'Not found', traceId: 'abc', retryable: false },
    };
    expect(ErrorEnvelopeSchema.parse(ok)).toEqual(ok);
    expect(ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, code: 'teapot' } }).success).toBe(
      false,
    );
    expect(ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, message: '' } }).success).toBe(
      false,
    );
  });
});

describe('health contract', () => {
  it('accepts a well-formed response and rejects a bad timestamp', () => {
    const health = {
      status: 'ok',
      service: 'nexus-api',
      version: 'dev',
      environment: 'test',
      time: new Date().toISOString(),
    };
    expect(HealthResponseSchema.parse(health)).toEqual(health);
    expect(HealthResponseSchema.safeParse({ ...health, time: 'yesterday' }).success).toBe(false);
  });
});
