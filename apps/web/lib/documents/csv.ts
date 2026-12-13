import { csvBlocks, DocumentProblemError, type DocumentBlock } from '@nexus/core';
import { DOCUMENT_LIMITS } from '@nexus/shared';
import Papa from 'papaparse';

export interface CsvContent {
  readonly blocks: DocumentBlock[];
  /** The file has rows past `maxCsvRows`, which were not read. */
  readonly truncated: boolean;
}

/**
 * A CSV file's text, read with papaparse in the document worker; papaparse finds the delimiter
 * (commas, semicolons, tabs or bars). Rows past `maxCsvRows` are left out, and a file wider than
 * `maxCsvColumns` is refused.
 */
export function readCsv(text: string): CsvContent {
  const limit = DOCUMENT_LIMITS.maxCsvRows;
  // One row past the limit shows whether the file has more.
  const { data } = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy', preview: limit + 1 });
  const truncated = data.length > limit;
  const rows = truncated ? data.slice(0, limit) : data;
  const columns = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
  if (columns > DOCUMENT_LIMITS.maxCsvColumns) throw new DocumentProblemError('too_many_columns');
  return { blocks: csvBlocks(rows, { truncated }), truncated };
}
