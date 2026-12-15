import { describe, expect, it } from 'vitest';
import { latencyTable, percentile, percentiles, serverTimings } from '../src/latency';

describe('latency percentiles', () => {
  it('takes the nearest rank, whatever the order', () => {
    const values = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
    expect(percentile(values, 50)).toBe(5);
    expect(percentile(values, 95)).toBe(10);
    expect(percentile(values, 10)).toBe(1);
    expect(percentiles(values)).toEqual({ n: 10, p50: 5, p95: 10, max: 10 });
    expect(percentiles([7])).toEqual({ n: 1, p50: 7, p95: 7, max: 7 });
    // With 100 values, p95 is the 95th smallest.
    expect(
      percentile(
        Array.from({ length: 100 }, (_, index) => index + 1),
        95,
      ),
    ).toBe(95);
  });

  it('refuses no values and a percentile out of range', () => {
    expect(() => percentile([], 50)).toThrow(/No values/u);
    expect(() => percentile([1], 0)).toThrow(/Bad percentile/u);
    expect(() => percentile([1], 101)).toThrow(/Bad percentile/u);
  });

  it('writes a table', () => {
    expect(
      latencyTable([
        { label: 'GET /x', timings: { n: 3, p50: 4.25, p95: 12.4, max: 30 }, failures: 1 },
      ]),
    ).toBe(
      [
        '| Request | n | p50 | p95 | max | not as expected |',
        '| --- | --- | --- | --- | --- | --- |',
        '| GET /x | 3 | 4.3 ms | 12 ms | 30 ms | 1 |',
      ].join('\n'),
    );
  });

  it("reads the API's own time from its log, ids folded and statuses apart", () => {
    const entry = (path: string, status: number, durationMs: number) =>
      [
        '{',
        "  level: 'info',",
        "  message: 'request',",
        "  traceId: 'df8344ec5b96addd823711a6d0756ead',",
        "  spanId: '75f51d474eb619ab',",
        '  parentId: null,',
        "  method: 'GET',",
        `  path: '${path}',`,
        `  status: ${String(status)},`,
        `  durationMs: ${String(durationMs)}`,
        '}',
        `[wrangler:info] GET ${path} ${String(status)} OK (8ms)`,
      ].join('\n');
    const log = [
      entry('/api/v1/me', 200, 3),
      entry('/api/v1/me', 200, 5),
      entry('/api/v1/conversations/0b4c9a4e-1f2d-4c3b-9a8e-7f6d5c4b3a21', 200, 4),
      entry('/api/v1/admin', 403, 1),
      "{ level: 'warn', message: 'turn_already_closed' }",
    ].join('\n');
    expect(serverTimings(log)).toEqual([
      { label: '`GET /api/v1/admin` (403)', timings: percentiles([1]), failures: 0 },
      { label: '`GET /api/v1/conversations/{id}`', timings: percentiles([4]), failures: 0 },
      { label: '`GET /api/v1/me`', timings: percentiles([3, 5]), failures: 0 },
    ]);
  });
});
