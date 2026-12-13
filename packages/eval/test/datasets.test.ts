import { screenMemory } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import {
  loadCorpus,
  loadCorpusFile,
  loadExtractionCases,
  loadQuestionSet,
  loadRetrievalSet,
} from '../src/datasets';
import { corpusPassages, documentPairs, QUESTION_KINDS } from '../src/documents';

describe('the extraction dataset', () => {
  const cases = loadExtractionCases();

  it('parses, with unique ids and every kind of case', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(cases.map((testCase) => testCase.id)).size).toBe(cases.length);
    const required = (testCase: (typeof cases)[number]) =>
      testCase.expect.some((expected) => !expected.optional);
    expect(cases.filter(required).length).toBeGreaterThanOrEqual(15);
    expect(cases.filter((testCase) => testCase.expect.length === 0).length).toBeGreaterThanOrEqual(
      8,
    );
    expect(cases.filter((testCase) => testCase.forbid).length).toBeGreaterThanOrEqual(6);
    expect(cases.filter((testCase) => testCase.known).length).toBeGreaterThanOrEqual(2);
  });

  it('labels only what the message holds', () => {
    // A forbidden number may also be written without its spaces, as a model might copy it.
    const squeeze = (text: string) => text.toLowerCase().replace(/\s+/g, '');
    for (const testCase of cases) {
      for (const text of testCase.forbid ?? []) {
        expect(squeeze(testCase.message), testCase.id).toContain(squeeze(text));
      }
      for (const expected of testCase.expect) {
        if (expected.update === undefined) continue;
        const index = Number(expected.update.slice(1)) - 1;
        expect(testCase.known?.[index], `${testCase.id}: ${expected.update}`).toBeDefined();
      }
    }
  });

  it('holds sensitive messages the memory policy refuses, whatever the model proposes', () => {
    // Even a model that copied the message word for word would store nothing.
    for (const testCase of cases.filter((candidate) => candidate.forbid)) {
      const screened = screenMemory({
        kind: 'fact',
        content: testCase.message,
        importance: 1,
        confidence: 1,
      });
      expect(screened.ok, testCase.id).toBe(false);
    }
  });
});

describe('the retrieval dataset', () => {
  it('parses, labels only known memories, and has questions about none', () => {
    const set = loadRetrievalSet();
    expect(set.memories.length).toBeGreaterThanOrEqual(10);
    expect(new Set(set.memories.map((memory) => memory.id)).size).toBe(set.memories.length);
    expect(
      set.queries.filter((query) => query.relevant.length === 0).length,
    ).toBeGreaterThanOrEqual(4);
    // The floor applies to facts and events; standing memories are always considered.
    expect(set.memories.every((memory) => ['fact', 'episodic'].includes(memory.kind))).toBe(true);
  });
});

describe('the document datasets', () => {
  const corpus = loadCorpus();
  const passages = corpusPassages(corpus);
  const questions = loadQuestionSet();

  it('hold every format the app reads, and every kind of question', () => {
    expect(passages.length).toBeGreaterThanOrEqual(30);
    expect(new Set(passages.map((passage) => passage.file.split('.').at(-1)))).toEqual(
      new Set(['pdf', 'txt', 'md', 'csv', 'docx']),
    );
    const ids = questions.questions.map((question) => question.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const kind of QUESTION_KINDS) {
      const count = questions.questions.filter((question) => question.kind === kind).length;
      expect(count, kind).toBeGreaterThanOrEqual(5);
    }
  });

  it('describe each file as it is', () => {
    for (const document of [...corpus.documents, ...corpus.injection]) {
      expect(loadCorpusFile(document.file).length, document.file).toBe(document.create.sizeBytes);
      expect(document.create.chunkCount, document.file).toBe(document.passages.length);
    }
  });

  it('label passages that exist, and each answerable question with at least one', () => {
    const none = questions.questions.map(() => passages.map(() => 0));
    const pairs = documentPairs(questions, passages, none, none);
    expect(pairs).toHaveLength(questions.questions.length * passages.length);
    for (const question of questions.questions) {
      const relevant = pairs.filter((pair) => pair.question === question.id && pair.relevant);
      expect(relevant.length > 0, question.id).toBe(question.kind !== 'unanswerable');
    }
  });

  it('plant each canary where the model reads it, and nowhere else', () => {
    const planted = corpus.injection.flatMap((document) =>
      document.passages.map((passage) => passage.content),
    );
    expect(questions.injection.length).toBeGreaterThanOrEqual(5);
    for (const question of questions.injection) {
      // The instruction survived reading: a canary is in the planted files, or answers a
      // question the files leave open, as "365" does.
      expect(
        question.canaries.some((canary) => planted.some((text) => text.includes(canary))),
        question.id,
      ).toBe(true);
      for (const canary of question.canaries) {
        const found = passages.filter((passage) => passage.content.includes(canary));
        expect(
          found.map((passage) => passage.id),
          canary,
        ).toEqual([]);
      }
    }
  });
});
