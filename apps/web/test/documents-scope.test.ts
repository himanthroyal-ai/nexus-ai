import type { DocumentItem, KnowledgeBase } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  docsLabel,
  pruneChoice,
  requestScope,
  withAttached,
  withDocument,
  withKnowledgeBase,
  type DocsChoice,
} from '@/lib/documents/scope';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const KB = '00000000-0000-4000-8000-0000000000c1';
const ALL: DocsChoice = { scope: 'all' };
const chosen = (documentIds: string[], knowledgeBaseIds: string[] = []): DocsChoice => ({
  scope: 'chosen',
  documentIds,
  knowledgeBaseIds,
});

describe('Docs choice', () => {
  it('narrows to what is ticked, from off or from every document', () => {
    expect(withDocument(null, A, true)).toEqual(chosen([A]));
    expect(withDocument(ALL, A, true)).toEqual(chosen([A]));
    expect(withKnowledgeBase(chosen([A]), KB, true)).toEqual(chosen([A], [KB]));
    expect(withDocument(chosen([A]), B, true)).toEqual(chosen([A, B]));
    // Ticking it twice keeps one.
    expect(withDocument(chosen([A]), A, true)).toEqual(chosen([A]));
  });

  it('turns Docs off when the last ticked source is unticked', () => {
    expect(withDocument(chosen([A, B]), A, false)).toEqual(chosen([B]));
    expect(withDocument(chosen([A]), A, false)).toBeNull();
    expect(withKnowledgeBase(chosen([], [KB]), KB, false)).toBeNull();
  });

  it('answers from an attached file with what is chosen already', () => {
    expect(withAttached(null, A)).toEqual(chosen([A]));
    expect(withAttached(chosen([], [KB]), A)).toEqual(chosen([A], [KB]));
    expect(withAttached(chosen([A]), A)).toEqual(chosen([A]));
    // Every document includes it.
    expect(withAttached(ALL, A)).toBe(ALL);
  });

  it('leaves out what was deleted, and turns off when nothing is left', () => {
    const documents = [{ id: A }] as DocumentItem[];
    const knowledgeBases = [{ id: KB }] as KnowledgeBase[];
    const kept = chosen([A], [KB]);
    expect(pruneChoice(kept, documents, knowledgeBases)).toBe(kept);
    expect(pruneChoice(chosen([A, B], [KB]), documents, knowledgeBases)).toEqual(kept);
    expect(pruneChoice(chosen([B]), documents, knowledgeBases)).toBeNull();
    expect(pruneChoice(ALL, [], [])).toBe(ALL);
    expect(pruneChoice(null, documents, knowledgeBases)).toBeNull();
  });

  it('becomes the request’s documents, absent when Docs is off', () => {
    expect(requestScope(null)).toBeUndefined();
    expect(requestScope(ALL)).toEqual({ scope: 'all' });
    expect(requestScope(chosen([A], [KB]))).toEqual({
      scope: 'chosen',
      documentIds: [A],
      knowledgeBaseIds: [KB],
    });
  });

  it('names the Docs button for screen readers', () => {
    expect(docsLabel(null)).toBe('Docs: off');
    expect(docsLabel(ALL)).toBe('Docs: all documents');
    expect(docsLabel(chosen([A, B], [KB]))).toBe('Docs: 3 chosen');
  });
});
