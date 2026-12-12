import { readFileSync } from 'node:fs';
import { ExtractionCaseSchema, type ExtractionCase } from './cases';
import { RetrievalSetSchema, type RetrievalSet } from './retrieval';

const DATASETS = new URL('../datasets/', import.meta.url);

/** The labelled extraction messages, one JSON object per line. */
export function loadExtractionCases(
  url: URL = new URL('memory-extraction.v1.jsonl', DATASETS),
): ExtractionCase[] {
  return readFileSync(url, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, index) => {
      const parsed = ExtractionCaseSchema.safeParse(JSON.parse(line));
      if (!parsed.success) throw new Error(`Line ${String(index + 1)}: ${parsed.error.message}`);
      return parsed.data;
    });
}

/** One user's memories and labelled questions, for calibrating the relevance floor. */
export function loadRetrievalSet(
  url: URL = new URL('memory-retrieval.v1.json', DATASETS),
): RetrievalSet {
  return RetrievalSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}
