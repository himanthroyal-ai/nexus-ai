import { readFileSync } from 'node:fs';
import { ExtractionCaseSchema, type ExtractionCase } from './cases';
import { CorpusSchema, QuestionSetSchema, type Corpus, type QuestionSet } from './documents';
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

/** The fixture corpus as the app's parsers cut it, ready to index through the API. */
export function loadCorpus(url: URL = new URL('documents-passages.v2.json', DATASETS)): Corpus {
  return CorpusSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}

/** A file of the fixture corpus (`Corpus` names them), as bytes. */
export function loadCorpusFile(file: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`documents/${file}`, DATASETS)));
}

/** Labelled questions about the fixture corpus. */
export function loadQuestionSet(
  url: URL = new URL('documents-questions.v2.json', DATASETS),
): QuestionSet {
  return QuestionSetSchema.parse(JSON.parse(readFileSync(url, 'utf8')));
}
