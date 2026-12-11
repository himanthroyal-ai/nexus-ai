import { describe, expect, it } from 'vitest';
import {
  continueTrace,
  formatTraceparent,
  newSpanId,
  newTraceId,
  parseTraceparent,
} from '../src/trace';

const VALID = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('parseTraceparent', () => {
  it('parses a valid header (W3C example)', () => {
    expect(parseTraceparent(VALID)).toEqual({
      version: '00',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      parentId: '00f067aa0ba902b7',
      flags: '01',
    });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['uppercase hex', VALID.toUpperCase()],
    ['short trace id', '00-4bf92f3577b34da6a3ce929d0e0e473-00f067aa0ba902b7-01'],
    ['all-zero trace id', '00-00000000000000000000000000000000-00f067aa0ba902b7-01'],
    ['all-zero parent id', '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01'],
    ['forbidden version ff', 'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'],
    ['extra fields on version 00', `${VALID}-extra`],
    ['garbage', 'not-a-trace'],
  ])('rejects %s', (_label, header) => {
    expect(parseTraceparent(header)).toBeNull();
  });

  it('accepts extra fields on a future version', () => {
    expect(parseTraceparent(`01${VALID.slice(2)}-future`)?.version).toBe('01');
  });
});

describe('id generation', () => {
  it('produces lowercase hex of the right length, unique across calls', () => {
    const traceIds = new Set(Array.from({ length: 200 }, newTraceId));
    expect(traceIds.size).toBe(200);
    for (const id of traceIds) expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(newSpanId()).toMatch(/^[0-9a-f]{16}$/);
  });

  it('formats a header that parses back', () => {
    const traceId = newTraceId();
    const spanId = newSpanId();
    expect(parseTraceparent(formatTraceparent(traceId, spanId))).toMatchObject({
      traceId,
      parentId: spanId,
      flags: '01',
    });
    expect(formatTraceparent(traceId, spanId, false).endsWith('-00')).toBe(true);
  });
});

describe('continueTrace', () => {
  it('keeps the incoming trace id and mints a new span', () => {
    const ctx = continueTrace(VALID);
    expect(ctx.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(ctx.parentId).toBe('00f067aa0ba902b7');
    expect(ctx.spanId).not.toBe('00f067aa0ba902b7');
  });

  it('starts a fresh trace when the header is invalid', () => {
    const ctx = continueTrace('garbage');
    expect(ctx.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(ctx.parentId).toBeNull();
  });
});
