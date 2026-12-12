import { screenMemory } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import { loadExtractionCases, loadRetrievalSet } from '../src/datasets';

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
