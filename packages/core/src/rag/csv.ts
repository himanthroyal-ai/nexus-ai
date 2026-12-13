import { tidyLine, type DocumentBlock } from './blocks';

/**
 * CSV files are profiled rather than indexed row by row (ARCHITECTURE §5.2): a summary of each
 * column, then the first rows as tables. Questions about totals over every row go to the
 * structured-data tool (Phase 7).
 */
export type CsvColumnType = 'integer' | 'number' | 'boolean' | 'date' | 'text' | 'empty';

export interface CsvColumn {
  readonly name: string;
  readonly type: CsvColumnType;
  /** Rows with a value in this column. */
  readonly filled: number;
  /** Different values, counted up to `DISTINCT_CAP`. */
  readonly distinct: number;
  readonly distinctCapped: boolean;
  /** For numbers and dates. */
  readonly min?: string;
  readonly max?: string;
  readonly mean?: number;
  /** The commonest values of a column with few of them, some repeated. */
  readonly top?: readonly { readonly value: string; readonly count: number }[];
  /** A few values, for a column with many. */
  readonly examples?: readonly string[];
}

export interface CsvProfile {
  /** Data rows, the header not counted. */
  readonly rows: number;
  readonly header: boolean;
  readonly columns: readonly CsvColumn[];
}

/** Rows indexed as tables after the profile. */
export const CSV_ROWS_INDEXED = 2000;
const DISTINCT_CAP = 1000;
const TOP_VALUES = 5;
const FEW_VALUES = 50;

const NUMBER = /^[-+]?[$€£₹¥]?\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?%?$/u;
const DECIMAL = /[.eE]/;
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const OTHER_DATE = /^\d{1,2}[/.-]\d{1,2}[/.-](?:\d{2}|\d{4})$/;
const BOOLEAN = /^(?:true|false|yes|no)$/i;

const numberValue = (value: string) => Number(value.replace(/[$€£₹¥,%\s]/gu, ''));
const looksTyped = (value: string) =>
  NUMBER.test(value) || ISO_DATE.test(value) || OTHER_DATE.test(value);

/**
 * Whether the first row names the columns: none of its cells is a number or a date, and either
 * some column below it holds numbers or dates, or its cells are all filled and all different.
 */
export function hasHeaderRow(rows: readonly (readonly string[])[]): boolean {
  const [first, ...rest] = rows;
  if (!first || first.length === 0) return false;
  const cells = first.map(tidyLine);
  if (cells.some(looksTyped)) return false;
  const typedBelow = cells.some((_, column) =>
    rest.slice(0, 50).some((row) => looksTyped(tidyLine(row[column] ?? ''))),
  );
  return typedBelow || (cells.every((cell) => cell !== '') && new Set(cells).size === cells.length);
}

/** A cell's number, read as the profiles read them ($1,250.50 is 1250.5), or undefined. */
export function csvNumber(value: string): number | undefined {
  const text = tidyLine(value);
  if (!NUMBER.test(text)) return undefined;
  const number = numberValue(text);
  return Number.isFinite(number) ? number : undefined;
}

/** Whether a cell is an ISO date (2026-12-13), with a time or not: such dates sort as text. */
export function csvIsoDate(value: string): boolean {
  return ISO_DATE.test(tidyLine(value));
}

/** The columns' names (from the header row, else "Column 1", "Column 2"…) and the data rows. */
export function csvColumns(rows: readonly (readonly string[])[]): {
  readonly header: boolean;
  readonly names: readonly string[];
  readonly data: readonly (readonly string[])[];
} {
  const header = hasHeaderRow(rows);
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
  const names = Array.from({ length: width }, (_, index) => {
    const name = header ? tidyLine(rows[0]?.[index] ?? '') : '';
    return name !== '' ? name : `Column ${String(index + 1)}`;
  });
  return { header, names, data: header ? rows.slice(1) : rows };
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(6)));
}

function profileColumn(name: string, values: readonly string[]): CsvColumn {
  const filled = values.filter((value) => value !== '');
  const counts = new Map<string, number>();
  let capped = false;
  for (const value of filled) {
    const known = counts.get(value);
    if (known !== undefined) counts.set(value, known + 1);
    else if (counts.size < DISTINCT_CAP) counts.set(value, 1);
    else capped = true;
  }
  const base = { name, filled: filled.length, distinct: counts.size, distinctCapped: capped };
  if (filled.length === 0) return { ...base, type: 'empty' };

  if (filled.every((value) => NUMBER.test(value))) {
    const numbers = filled.map(numberValue).filter(Number.isFinite);
    const sum = numbers.reduce((total, value) => total + value, 0);
    return {
      ...base,
      type: filled.some((value) => DECIMAL.test(value.replace(/,/g, ''))) ? 'number' : 'integer',
      min: formatNumber(numbers.reduce((low, value) => Math.min(low, value), Infinity)),
      max: formatNumber(numbers.reduce((high, value) => Math.max(high, value), -Infinity)),
      mean: numbers.length > 0 ? Number((sum / numbers.length).toPrecision(6)) : 0,
    };
  }
  if (filled.every((value) => ISO_DATE.test(value))) {
    const sorted = [...filled].sort();
    return { ...base, type: 'date', min: sorted[0] ?? '', max: sorted.at(-1) ?? '' };
  }
  if (filled.every((value) => ISO_DATE.test(value) || OTHER_DATE.test(value))) {
    return { ...base, type: 'date', examples: [...counts.keys()].slice(0, 3) };
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const type: CsvColumnType = filled.every((value) => BOOLEAN.test(value)) ? 'boolean' : 'text';
  // Counts say something only when values repeat; a column of identifiers gets examples.
  if (!capped && counts.size <= FEW_VALUES && counts.size < filled.length) {
    return {
      ...base,
      type,
      top: ranked.slice(0, TOP_VALUES).map(([value, count]) => ({ value, count })),
    };
  }
  return { ...base, type, examples: ranked.slice(0, 3).map(([value]) => value) };
}

/** The profile of a CSV file's rows (as a parser such as papaparse returns them). */
export function profileCsv(rows: readonly (readonly string[])[]): CsvProfile {
  const { header, names, data } = csvColumns(rows);
  const columns = names.map((name, index) =>
    profileColumn(
      name,
      data.map((row) => tidyLine(row[index] ?? '')),
    ),
  );
  return { rows: data.length, header, columns };
}

function describeValues(column: CsvColumn): string {
  if (column.type === 'empty') return 'no values';
  if (column.min !== undefined && column.max !== undefined) {
    const range = `${column.min} to ${column.max}`;
    return column.mean === undefined ? range : `${range}, mean ${formatNumber(column.mean)}`;
  }
  if (column.top) {
    return column.top.map((entry) => `${entry.value} (${String(entry.count)})`).join(', ');
  }
  return `e.g. ${(column.examples ?? []).join(', ')}`;
}

const plural = (count: number, word: string) =>
  `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

export interface CsvBlockOptions {
  /** Rows given as tables; the profile covers them all. */
  readonly maxRows?: number;
  /** The file has rows past those read (`DOCUMENT_LIMITS.maxCsvRows`). */
  readonly truncated?: boolean;
}

/**
 * Blocks for a CSV file: the profile, then the first rows (`CSV_ROWS_INDEXED`) as a table, which
 * the chunker splits with the header above every part.
 */
export function csvBlocks(
  rows: readonly (readonly string[])[],
  { maxRows = CSV_ROWS_INDEXED, truncated = false }: CsvBlockOptions = {},
): DocumentBlock[] {
  const profile = profileCsv(rows);
  const names = profile.columns.map((column) => column.name);
  const data = (profile.header ? rows.slice(1) : rows).slice(0, Math.max(0, maxRows));
  const summary = [
    `${plural(profile.rows, 'row')} and ${plural(profile.columns.length, 'column')}.`,
    truncated ? ' The file has more rows, which were not read.' : '',
    profile.header ? '' : ' The file has no header row, so the columns are numbered.',
    data.length < profile.rows ? ` The first ${plural(data.length, 'row')} are indexed below.` : '',
  ].join('');
  const blocks: DocumentBlock[] = [
    { kind: 'heading', level: 1, text: 'Columns' },
    { kind: 'paragraph', text: summary },
    {
      kind: 'table',
      rows: [
        ['Column', 'Type', 'Filled', 'Distinct', 'Values'],
        ...profile.columns.map((column) => [
          column.name,
          column.type,
          String(column.filled),
          `${String(column.distinct)}${column.distinctCapped ? '+' : ''}`,
          describeValues(column),
        ]),
      ],
    },
  ];
  if (data.length > 0) {
    blocks.push(
      { kind: 'heading', level: 1, text: 'Rows' },
      {
        kind: 'table',
        rows: [names, ...data.map((row) => names.map((_, index) => tidyLine(row[index] ?? '')))],
      },
    );
  }
  return blocks;
}
