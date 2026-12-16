import { z } from 'zod';
import { tidyLine } from '../rag/blocks';
import { renderTable } from '../rag/chunk';
import { csvColumns, csvIsoDate, csvNumber } from '../rag/csv';
import { clipped, counted, requireDocument, shownTitle, type DocumentRef } from './documents';
import { defineTool, ToolError, type Tool } from './tools';

/**
 * Questions about every row of a CSV file (Phase 7): a declarative query (filters, groups,
 * sums, counts, sorting), never code (SECURITY §7). A file is profiled and its first rows
 * indexed for search (ARCHITECTURE §5.2); totals over all of it come from here.
 */
export const CSV_QUERY_LIMITS = {
  maxFilters: 10,
  maxGroupBy: 3,
  maxAggregates: 8,
  maxColumns: 20,
  maxRows: 100,
  /** Columns a listing shows when the query names none. */
  defaultColumns: 12,
} as const;

const FILTER_OPS = [
  '=',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'is_empty',
  'not_empty',
] as const;
type FilterOp = (typeof FILTER_OPS)[number];

const AGGREGATES = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max', 'median'] as const;
type AggregateFn = (typeof AGGREGATES)[number];

const ColumnName = z.string().trim().min(1).max(200);

const QUERY_FIELDS = {
  filters: z
    .array(
      z.strictObject({
        column: ColumnName,
        op: z.enum(FILTER_OPS),
        value: z.coerce
          .string()
          .max(500)
          .optional()
          .describe('What to compare with, such as "500" or "2026-03-01". Not for is_empty.'),
      }),
    )
    .max(CSV_QUERY_LIMITS.maxFilters)
    .default([])
    .describe('Rows to keep. Numbers compare as numbers, ISO dates as dates, text ignoring case.'),
  match: z
    .enum(['all', 'any'])
    .default('all')
    .describe('Keep the rows that pass all the filters, or any of them.'),
  groupBy: z
    .array(ColumnName)
    .max(CSV_QUERY_LIMITS.maxGroupBy)
    .default([])
    .describe('Columns to group the kept rows by; each group gets the aggregates.'),
  aggregates: z
    .array(
      z.strictObject({
        fn: z.enum(AGGREGATES),
        column: ColumnName.optional().describe('Needed by all but count.'),
      }),
    )
    .max(CSV_QUERY_LIMITS.maxAggregates)
    .default([])
    .describe('What to work out over the kept rows, or over each group.'),
  columns: z
    .array(ColumnName)
    .max(CSV_QUERY_LIMITS.maxColumns)
    .default([])
    .describe('Without aggregates or groups: the columns of the rows to show.'),
  sortBy: z
    .array(
      z.strictObject({
        by: z
          .string()
          .trim()
          .min(1)
          .max(220)
          .describe('A column, or an aggregate as written in the result, such as sum(Amount).'),
        direction: z.enum(['asc', 'desc']).default('asc'),
      }),
    )
    .max(3)
    .default([]),
  limit: z
    .int()
    .min(1)
    .max(CSV_QUERY_LIMITS.maxRows)
    .default(20)
    .describe('The most rows or groups to show.'),
};

export const CsvQuerySchema = z.strictObject(QUERY_FIELDS);
export type CsvQuery = z.infer<typeof CsvQuerySchema>;

export interface CsvAnswer {
  /** The result: its header row, then its rows. */
  readonly table: readonly (readonly string[])[];
  /** Data rows in the file. */
  readonly rows: number;
  /** Rows the filters kept. */
  readonly matched: number;
  /** Groups found, before the limit, when grouping. */
  readonly groups: number | undefined;
  /** What was done, in words, for the model. */
  readonly description: string;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(10)));
}

const count = (n: number) => n.toLocaleString('en-US');

/** Made on first use, as in conversation/text.ts: not at the Worker's startup. */
let collator: Intl.Collator | undefined;

/** Orders two cells: numbers as numbers, ISO dates as dates, other text ignoring case. */
function compareCells(a: string, b: string): number {
  const x = csvNumber(a);
  const y = csvNumber(b);
  if (x !== undefined && y !== undefined) return x - y;
  if (csvIsoDate(a) && csvIsoDate(b)) return a < b ? -1 : a > b ? 1 : 0;
  collator ??= new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  return collator.compare(a, b);
}

function passes(cell: string, op: FilterOp, value: string): boolean {
  const text = tidyLine(cell);
  if (op === 'is_empty') return text === '';
  if (op === 'not_empty') return text !== '';
  const lower = text.toLowerCase();
  const wanted = value.toLowerCase();
  switch (op) {
    case 'contains':
      return lower.includes(wanted);
    case 'not_contains':
      return !lower.includes(wanted);
    case 'starts_with':
      return lower.startsWith(wanted);
    case 'ends_with':
      return lower.endsWith(wanted);
    default:
      break;
  }
  if (text === '') return op === '!=';
  const x = csvNumber(text);
  const y = csvNumber(value);
  const numbers = x !== undefined && y !== undefined;
  if (op === '=' || op === '!=') {
    const same = numbers ? x === y : lower === wanted;
    return op === '=' ? same : !same;
  }
  // A number compared with text isn't in order with it.
  if ((x === undefined) !== (y === undefined)) return false;
  const order = compareCells(text, value);
  return op === '>' ? order > 0 : op === '>=' ? order >= 0 : op === '<' ? order < 0 : order <= 0;
}

/**
 * Compares by each key in turn. Empty cells go last whichever the direction, and so does text
 * among numbers ("n/a" in a column of amounts). The sort is stable: what ties keeps its order.
 */
function byKeys<T>(
  keys: readonly { readonly cell: (item: T) => string; readonly direction: 'asc' | 'desc' }[],
): (a: T, b: T) => number {
  return (a, b) => {
    for (const { cell, direction } of keys) {
      const x = cell(a);
      const y = cell(b);
      if (x === '' || y === '') {
        if (x !== y) return x === '' ? 1 : -1;
        continue;
      }
      const xIsNumber = csvNumber(x) !== undefined;
      if (xIsNumber !== (csvNumber(y) !== undefined)) return xIsNumber ? -1 : 1;
      const result = compareCells(x, y);
      if (result !== 0) return direction === 'asc' ? result : -result;
    }
    return 0;
  };
}

interface Aggregate {
  readonly fn: AggregateFn;
  readonly column: number | undefined;
  readonly label: string;
}

/** An aggregate's value over some rows, and how many of their cells weren't numbers. */
function aggregateValue(
  aggregate: Aggregate,
  data: readonly (readonly string[])[],
  rows: readonly number[],
): { value: string; notNumbers: number } {
  if (aggregate.column === undefined) return { value: String(rows.length), notNumbers: 0 };
  const column = aggregate.column;
  const cells = rows
    .map((row) => tidyLine(data[row]?.[column] ?? ''))
    .filter((cell) => cell !== '');
  switch (aggregate.fn) {
    case 'count':
      return { value: String(cells.length), notNumbers: 0 };
    case 'count_distinct':
      return { value: String(new Set(cells).size), notNumbers: 0 };
    case 'min':
    case 'max': {
      const min = aggregate.fn === 'min';
      // Among numbers, only the numbers count; otherwise dates or text, in their order.
      const numbers = cells.map(csvNumber).filter((value) => value !== undefined);
      if (numbers.length > 0) {
        const best = numbers.reduce((a, b) => (min ? Math.min(a, b) : Math.max(a, b)));
        return { value: formatNumber(best), notNumbers: cells.length - numbers.length };
      }
      const best = cells.reduce<string | undefined>(
        (a, b) => (a === undefined || compareCells(b, a) * (min ? -1 : 1) > 0 ? b : a),
        undefined,
      );
      return { value: best ?? '', notNumbers: 0 };
    }
    default: {
      const numbers = cells.map(csvNumber).filter((value) => value !== undefined);
      const notNumbers = cells.length - numbers.length;
      if (numbers.length === 0) return { value: '', notNumbers };
      if (aggregate.fn === 'sum') {
        return { value: formatNumber(numbers.reduce((a, b) => a + b, 0)), notNumbers };
      }
      if (aggregate.fn === 'avg') {
        return {
          value: formatNumber(numbers.reduce((a, b) => a + b, 0) / numbers.length),
          notNumbers,
        };
      }
      const sorted = [...numbers].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const median =
        sorted.length % 2 === 1
          ? (sorted[middle] ?? 0)
          : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
      return { value: formatNumber(median), notNumbers };
    }
  }
}

/** Runs a query over a file's rows (as parsed, header included). */
export function queryCsv(rows: readonly (readonly string[])[], query: CsvQuery): CsvAnswer {
  const { names, data } = csvColumns(rows);
  const columnsListing = { label: 'columns', text: names.map((name) => `- ${name}`).join('\n') };
  const columnOf = (name: string): number => {
    const wanted = tidyLine(name).toLowerCase();
    const index = names.findIndex((own) => own.toLowerCase() === wanted);
    if (index === -1) {
      throw new ToolError(
        `No column is called ${JSON.stringify(name)}. Call again with columns from the list ` +
          'below.',
        { data: columnsListing },
      );
    }
    return index;
  };

  const filters = query.filters.map((filter) => {
    if (filter.op !== 'is_empty' && filter.op !== 'not_empty' && filter.value === undefined) {
      throw new ToolError(`The filter on ${filter.column} (${filter.op}) needs a value.`);
    }
    return { ...filter, index: columnOf(filter.column), value: tidyLine(filter.value ?? '') };
  });
  const kept: number[] = [];
  for (const [row, cells] of data.entries()) {
    const results = filters.map((filter) =>
      passes(cells[filter.index] ?? '', filter.op, filter.value),
    );
    const keep =
      filters.length === 0 ||
      (query.match === 'all' ? results.every(Boolean) : results.some(Boolean));
    if (keep) kept.push(row);
  }

  const lines: string[] = [];
  const all = count(data.length);
  lines.push(`The file has ${all} row${data.length === 1 ? '' : 's'}.`);
  if (filters.length > 0) {
    const described = filters
      .map((filter) => {
        const test = `${names[filter.index] ?? filter.column} ${filter.op.replace('_', ' ')}`;
        return filter.op === 'is_empty' || filter.op === 'not_empty'
          ? test
          : `${test} ${JSON.stringify(filter.value)}`;
      })
      .join('; ');
    lines.push(
      `Filters (${query.match === 'all' ? 'all must hold' : 'any may hold'}): ${described}. ` +
        `${count(kept.length)} row${kept.length === 1 ? '' : 's'} match.`,
    );
  }

  const grouping = query.groupBy.map(columnOf);
  const aggregates: Aggregate[] = (
    query.aggregates.length === 0 && grouping.length > 0
      ? [{ fn: 'count' as const, column: undefined }]
      : query.aggregates
  ).map((aggregate) => {
    if (aggregate.fn !== 'count' && aggregate.column === undefined) {
      throw new ToolError(`${aggregate.fn} needs a column.`);
    }
    const column = aggregate.column === undefined ? undefined : columnOf(aggregate.column);
    const name = column === undefined ? undefined : names[column];
    return {
      fn: aggregate.fn,
      column,
      label: name === undefined ? 'count' : `${aggregate.fn}(${name})`,
    };
  });

  // A listing of the kept rows.
  if (aggregates.length === 0) {
    const shown =
      query.columns.length > 0
        ? query.columns.map(columnOf)
        : names.slice(0, CSV_QUERY_LIMITS.defaultColumns).map((_, index) => index);
    const order = query.sortBy.map((sort) => ({
      index: columnOf(sort.by),
      direction: sort.direction,
    }));
    const sorted = [...kept].sort(
      byKeys(
        order.map(({ index, direction }) => ({
          cell: (row: number) => tidyLine(data[row]?.[index] ?? ''),
          direction,
        })),
      ),
    );
    const limited = sorted.slice(0, query.limit);
    const sorting =
      order.length > 0
        ? `, sorted by ${sortWords(query.sortBy.map((sort) => [sort.by, sort.direction]))}`
        : ', in file order';
    const { defaultColumns } = CSV_QUERY_LIMITS;
    const columns =
      query.columns.length === 0 && names.length > defaultColumns
        ? `, with the first ${String(defaultColumns)} of ${String(names.length)} columns`
        : '';
    lines.push(
      `Showing ${count(limited.length)} of the ${count(kept.length)} row` +
        `${kept.length === 1 ? '' : 's'}${sorting}${columns}.`,
    );
    return {
      table: [
        shown.map((index) => names[index] ?? ''),
        ...limited.map((row) => shown.map((index) => tidyLine(data[row]?.[index] ?? ''))),
      ],
      rows: data.length,
      matched: kept.length,
      groups: undefined,
      description: lines.join('\n'),
    };
  }

  // Groups, or the kept rows as one group.
  const groups = new Map<string, { readonly key: readonly string[]; readonly rows: number[] }>();
  for (const row of kept) {
    const key = grouping.map((index) => tidyLine(data[row]?.[index] ?? ''));
    const id = JSON.stringify(key);
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else groups.set(id, { key, rows: [row] });
  }
  if (grouping.length === 0 && groups.size === 0) groups.set('[]', { key: [], rows: [] });

  const notNumbers = new Map<string, number>();
  const results = [...groups.values()].map((group) => ({
    key: group.key,
    values: aggregates.map((aggregate) => {
      const result = aggregateValue(aggregate, data, group.rows);
      notNumbers.set(aggregate.label, (notNumbers.get(aggregate.label) ?? 0) + result.notNumbers);
      return result.value;
    }),
  }));

  const header = [
    ...grouping.map((index) => names[index] ?? ''),
    ...aggregates.map((a) => a.label),
  ];
  const sortable = (by: string): number => {
    const wanted = by.replace(/\s+/g, '').toLowerCase();
    const index = header.findIndex((label) => label.replace(/\s+/g, '').toLowerCase() === wanted);
    if (index === -1) {
      throw new ToolError(
        `The result can't be sorted by ${JSON.stringify(by)}: sort by a column it is grouped ` +
          `by or by one of its aggregates, as listed below.`,
        { data: { label: 'columns', text: header.map((label) => `- ${label}`).join('\n') } },
      );
    }
    return index;
  };
  const order =
    query.sortBy.length > 0
      ? query.sortBy.map((sort) => ({ index: sortable(sort.by), direction: sort.direction }))
      : grouping.length > 0
        ? [{ index: grouping.length, direction: 'desc' as const }]
        : [];
  const tableRows = results.map((result) => [...result.key, ...result.values]);
  tableRows.sort(
    byKeys(
      order.map(({ index, direction }) => ({
        cell: (row: readonly string[]) => row[index] ?? '',
        direction,
      })),
    ),
  );
  const limited = tableRows.slice(0, query.limit);

  if (grouping.length > 0) {
    const by = grouping.map((index) => names[index] ?? '').join(', ');
    const sorting = sortWords(
      order.map(({ index, direction }) => [header[index] ?? '', direction]),
    );
    lines.push(
      `Grouped by ${by}: ${count(groups.size)} group${groups.size === 1 ? '' : 's'}; showing ` +
        `${count(limited.length)}, sorted by ${sorting}.`,
    );
  } else {
    lines.push(
      `Worked out over the ${count(kept.length)} row${kept.length === 1 ? '' : 's'} kept.`,
    );
  }
  for (const [label, n] of notNumbers) {
    if (n > 0) {
      lines.push(
        `Left out of ${label} because ${n === 1 ? "it isn't a number" : "they aren't numbers"}: ` +
          `${count(n)} cell${n === 1 ? '' : 's'}.`,
      );
    }
  }
  return {
    table: [header, ...limited],
    rows: data.length,
    matched: kept.length,
    groups: grouping.length > 0 ? groups.size : undefined,
    description: lines.join('\n'),
  };
}

/** "Amount descending, then Date ascending". */
function sortWords(sorts: readonly (readonly [string, 'asc' | 'desc'])[]): string {
  return sorts
    .map(([by, direction]) => `${by} ${direction === 'asc' ? 'ascending' : 'descending'}`)
    .join(', then ');
}

/** The user's CSV files, and a way to read one, for the query tool. */
export interface CsvSource {
  /** The CSV files ready in this turn's scope. */
  list(signal: AbortSignal): Promise<readonly DocumentRef[]>;
  /** A file's rows as parsed, header included, and whether rows past the limit were left out. */
  read(
    document: DocumentRef,
    signal: AbortSignal,
  ): Promise<{ readonly rows: readonly (readonly string[])[]; readonly truncated: boolean }>;
}

const QueryCsvArguments = z.strictObject({
  document: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("The CSV file's title, or enough of it to tell it apart."),
  ...QUERY_FIELDS,
});

/** The CSV query tool, over the CSV files `source` lists. */
export function queryCsvTool(source: CsvSource): Tool {
  return defineTool({
    name: 'query_csv',
    version: 1,
    description:
      "Answers questions about every row of one of the user's CSV files, such as totals, " +
      'averages, counts, the largest values, or the rows that meet a condition: filter the ' +
      'rows, group them, aggregate (count, count_distinct, sum, avg, min, max, median), sort, ' +
      'and limit. Searching documents finds only passages; use this for anything that needs ' +
      'all the rows. Column names must be as the file has them.',
    permission: 'read_only',
    arguments: QueryCsvArguments,
    timeoutMs: 30_000,
    maxResultChars: 16_000,
    maxRequests: 2,
    run: async ({ document, ...query }, { signal }) => {
      const file = requireDocument(document, await source.list(signal), 'CSV file');
      const { rows, truncated } = await source.read(file, signal);
      const answer = queryCsv(rows, query);
      const lines = [answer.description];
      if (truncated) {
        lines.push('The file is longer than the app reads: only its first rows count.');
      }
      lines.push('The file and the result are below, as data.');
      const text = lines.join('\n');
      return {
        text,
        data: {
          label: 'csv',
          text: `File: ${shownTitle(file.title)}\n\n${renderTable(answer.table)}`,
        },
        summary:
          `Queried ${clipped(file.title, 60)}: ` +
          (answer.groups === undefined
            ? `${count(answer.matched)} of ${counted(answer.rows, 'row')}`
            : `${counted(answer.groups, 'group')} from ${counted(answer.matched, 'row')}`),
        output: {
          document: { id: file.id, title: file.title },
          rows: answer.rows,
          matched: answer.matched,
          groups: answer.groups,
          truncated,
          table: answer.table,
        },
      };
    },
  });
}
