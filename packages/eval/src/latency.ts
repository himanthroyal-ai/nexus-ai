/**
 * The API's latency (Phase 10, task 8): requests timed from the client, as percentiles. Pure
 * here; the run is `eval/latency.eval.ts`.
 */

export interface Percentiles {
  readonly n: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

/** The nearest-rank percentile of `values` (milliseconds): p in (0, 100]. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new Error('No values');
  if (!(p > 0 && p <= 100)) throw new Error(`Bad percentile: ${String(p)}`);
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1] ?? Number.NaN;
}

export function percentiles(values: readonly number[]): Percentiles {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: percentile(values, 100),
  };
}

export interface LatencyRow {
  readonly label: string;
  readonly timings: Percentiles;
  /** Responses that weren't the expected status, out of `timings.n`. */
  readonly failures: number;
}

const ms = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)} ms`;

/** A table of rows, for the report. */
export function latencyTable(rows: readonly LatencyRow[]): string {
  return [
    '| Request | n | p50 | p95 | max | not as expected |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| ${row.label} | ${String(row.timings.n)} | ${ms(row.timings.p50)} | ${ms(row.timings.p95)} | ${ms(row.timings.max)} | ${String(row.failures)} |`,
    ),
  ].join('\n');
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;

/**
 * The API's own time for each request, from its log: the `request` lines its middleware writes
 * (`method`, `path`, `status`, `durationMs`), as wrangler prints them. Ids in paths become
 * `{id}`; a row per method, path and status.
 */
export function serverTimings(log: string): LatencyRow[] {
  const groups = new Map<string, number[]>();
  const line =
    /message: 'request',[^}]*?method: '([A-Z]+)',\s*path: '([^']+)',\s*status: (\d+),\s*durationMs: (\d+)/gu;
  for (const match of log.matchAll(line)) {
    const [, method, path, status, duration] = match;
    if (method === undefined || path === undefined || duration === undefined) continue;
    const key = `\`${method} ${path.replace(UUID, '{id}')}\`${status === '200' ? '' : ` (${String(status)})`}`;
    groups.set(key, [...(groups.get(key) ?? []), Number(duration)]);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, values]) => ({ label, timings: percentiles(values), failures: 0 }));
}

/** How many calls a route's requests made to the database and to Durable Objects. */
export interface WaitsRow {
  readonly label: string;
  readonly n: number;
  /** Database calls a request made: the median and the most. */
  readonly db: { readonly p50: number; readonly max: number };
  readonly objects: { readonly p50: number; readonly max: number };
}

/**
 * The calls each request waited on, from the API's `request` lines (Phase 12): deployed, each
 * database call crosses to Singapore, so these counts are what network time multiplies.
 */
export function serverWaits(log: string): WaitsRow[] {
  const groups = new Map<string, { db: number[]; objects: number[] }>();
  const line =
    /message: 'request',[^}]*?method: '([A-Z]+)',\s*path: '([^']+)',\s*status: (\d+),[^}]*?dbCalls: (\d+),[^}]*?objectCalls: (\d+)/gu;
  for (const match of log.matchAll(line)) {
    const [, method, path, status, db, objects] = match;
    if (method === undefined || path === undefined || db === undefined || objects === undefined) {
      continue;
    }
    const key = `\`${method} ${path.replace(UUID, '{id}')}\`${status === '200' ? '' : ` (${String(status)})`}`;
    const group = groups.get(key) ?? { db: [], objects: [] };
    group.db.push(Number(db));
    group.objects.push(Number(objects));
    groups.set(key, group);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, { db, objects }]) => ({
      label,
      n: db.length,
      db: { p50: percentile(db, 50), max: Math.max(...db) },
      objects: { p50: percentile(objects, 50), max: Math.max(...objects) },
    }));
}

/** A Markdown table of `serverWaits`' rows. */
export function waitsTable(rows: readonly WaitsRow[]): string {
  return [
    '| Request | n | database calls (p50 / max) | Durable Object calls (p50 / max) |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| ${row.label} | ${String(row.n)} | ${String(row.db.p50)} / ${String(row.db.max)} | ${String(row.objects.p50)} / ${String(row.objects.max)} |`,
    ),
  ].join('\n');
}
