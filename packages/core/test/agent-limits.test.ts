import { describe, expect, it } from 'vitest';
import { CSV_QUERY_LIMITS, CsvQuerySchema, MAX_PLAN_STEPS, planTool } from '../src';

/**
 * Every cap on what the model may ask of the CSV query and the plan (Phase 10, TEST_REPORT §7):
 * each is taken at its limit and once past it, so a cap that slips, or vanishes, fails here.
 */
const many = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

describe('CSV query limits', () => {
  const at = (field: string, value: unknown) => CsvQuerySchema.safeParse({ [field]: value });

  const cases: readonly [string, number, (index: number) => unknown][] = [
    ['filters', CSV_QUERY_LIMITS.maxFilters, (i) => ({ column: `c${i}`, op: '=', value: 'x' })],
    ['groupBy', CSV_QUERY_LIMITS.maxGroupBy, (i) => `c${i}`],
    ['aggregates', CSV_QUERY_LIMITS.maxAggregates, (i) => ({ fn: 'sum', column: `c${i}` })],
    ['columns', CSV_QUERY_LIMITS.maxColumns, (i) => `c${i}`],
    ['sortBy', 3, (i) => ({ by: `c${i}` })],
  ];

  it('holds the numbers the tool describes', () => {
    expect(CSV_QUERY_LIMITS).toMatchObject({
      maxFilters: 10,
      maxGroupBy: 3,
      maxAggregates: 8,
      maxColumns: 20,
      maxRows: 100,
    });
  });

  it.each(cases)('takes %s up to %i, and refuses one more', (field, limit, make) => {
    expect(at(field, many(limit, make)).success).toBe(true);
    expect(at(field, many(limit + 1, make)).success).toBe(false);
  });

  it('shows 1 to 100 rows, never more or fewer', () => {
    expect(at('limit', CSV_QUERY_LIMITS.maxRows).success).toBe(true);
    expect(at('limit', CSV_QUERY_LIMITS.maxRows + 1).success).toBe(false);
    expect(at('limit', 1).success).toBe(true);
    expect(at('limit', 0).success).toBe(false);
    expect(at('limit', 2.5).success).toBe(false);
  });

  it('caps a column name at 200 characters, a sort key at 220, a value at 500', () => {
    expect(at('columns', ['a'.repeat(200)]).success).toBe(true);
    expect(at('columns', ['a'.repeat(201)]).success).toBe(false);
    expect(at('sortBy', [{ by: 'a'.repeat(220) }]).success).toBe(true);
    expect(at('sortBy', [{ by: 'a'.repeat(221) }]).success).toBe(false);
    const filter = (value: string) => [{ column: 'Amount', op: '=', value }];
    expect(at('filters', filter('1'.repeat(500))).success).toBe(true);
    expect(at('filters', filter('1'.repeat(501))).success).toBe(false);
  });

  it('refuses a field it does not know, so nothing slips in beside the query', () => {
    expect(CsvQuerySchema.safeParse({ code: 'rows.length' }).success).toBe(false);
  });
});

describe('Plan limits', () => {
  const plan = (steps: readonly string[]) => planTool.check(JSON.stringify({ steps }));
  const steps = (count: number, length = 10) => many(count, (i) => `${i}`.padEnd(length, '.'));

  it(`holds 2 to ${String(MAX_PLAN_STEPS)} steps`, () => {
    expect(MAX_PLAN_STEPS).toBe(8);
    expect(plan(steps(2)).ok).toBe(true);
    expect(plan(steps(1)).ok).toBe(false);
    expect(plan(steps(MAX_PLAN_STEPS)).ok).toBe(true);
    expect(plan(steps(MAX_PLAN_STEPS + 1)).ok).toBe(false);
  });

  it('caps a step at 200 characters, and refuses an empty one', () => {
    expect(plan(steps(2, 200)).ok).toBe(true);
    expect(plan(steps(2, 201)).ok).toBe(false);
    expect(plan(['Find the lease', '   ']).ok).toBe(false);
  });

  it('refuses a field beside the steps', () => {
    expect(planTool.check(JSON.stringify({ steps: steps(2), run: 'now' })).ok).toBe(false);
  });
});
