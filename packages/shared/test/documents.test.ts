import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_FAILURES,
  DOCUMENT_PROBLEMS,
  DocumentChunkInputSchema,
  DocumentPatchSchema,
  DocumentScopeSchema,
  KnowledgeBaseCreateSchema,
  KnowledgeBasePatchSchema,
  documentFailureMessage,
} from '../src';

/** The messages of a parse that failed; none when it passed. */
function problems(result: { error?: { issues: { message: string }[] } }): string[] {
  return result.error?.issues.map((issue) => issue.message) ?? [];
}

const DOCUMENT_ID = '7f0c2b9e-4a51-4c3e-9a8d-2f6b1e0c5d47';

describe('what the app says about a failed document', () => {
  it('explains a failure of indexing, and a problem with the file', () => {
    expect(documentFailureMessage('file_mismatch')).toBe(DOCUMENT_FAILURES.file_mismatch);
    expect(documentFailureMessage('no_text')).toBe(DOCUMENT_PROBLEMS.no_text);
  });

  it('says something general for no code, an unknown one, or a name every object has', () => {
    for (const code of [null, 'teapot', 'toString', 'constructor', '__proto__']) {
      expect(documentFailureMessage(code)).toBe("This document couldn't be added. Add it again.");
    }
  });
});

describe('a passage to index', () => {
  const passage = {
    ordinal: 0,
    content: 'The workshop opens at 9.',
    tokenCount: 6,
    pageStart: 2,
    pageEnd: 3,
    headingPath: 'Opening hours',
    charStart: 0,
    charEnd: 24,
  };

  it('has both its pages, or neither', () => {
    expect(DocumentChunkInputSchema.safeParse(passage).success).toBe(true);
    const unpaged = { ...passage, pageStart: null, pageEnd: null };
    expect(DocumentChunkInputSchema.safeParse(unpaged).success).toBe(true);
  });

  it('is refused when it ends before it starts', () => {
    const result = DocumentChunkInputSchema.safeParse({ ...passage, charStart: 30, charEnd: 24 });
    expect(problems(result)).toEqual(['A passage ends after it starts.']);
  });

  it('is refused with one page and not the other, or the last before the first', () => {
    for (const pages of [
      { pageStart: 2, pageEnd: null },
      { pageStart: null, pageEnd: 2 },
      { pageStart: 3, pageEnd: 2 },
    ]) {
      const result = DocumentChunkInputSchema.safeParse({ ...passage, ...pages });
      expect(problems(result)).toEqual([
        'A passage has both its pages or neither, the last after the first.',
      ]);
    }
  });
});

describe('names and titles', () => {
  it('refuses control characters, which could break a header or a layout', () => {
    const bell = String.fromCharCode(7);
    const newline = String.fromCharCode(10);
    const name = KnowledgeBaseCreateSchema.safeParse({ name: `Bills${bell}` });
    expect(problems(name)).toContain('Remove control characters.');
    const title = DocumentPatchSchema.safeParse({ title: `Hand${newline}book` });
    expect(problems(title)).toContain('Remove control characters.');
    expect(KnowledgeBaseCreateSchema.safeParse({ name: 'Bills 2026' }).success).toBe(true);
  });

  it('refuses a change to a knowledge base that changes nothing', () => {
    expect(problems(KnowledgeBasePatchSchema.safeParse({}))).toEqual([
      'Send at least one field to change.',
    ]);
    expect(KnowledgeBasePatchSchema.safeParse({ description: null }).success).toBe(true);
  });
});

describe('the documents an answer uses', () => {
  it('is every document, or those chosen', () => {
    expect(DocumentScopeSchema.parse({ scope: 'all' })).toEqual({ scope: 'all' });
    expect(DocumentScopeSchema.parse({ scope: 'chosen', documentIds: [DOCUMENT_ID] })).toEqual({
      scope: 'chosen',
      documentIds: [DOCUMENT_ID],
      knowledgeBaseIds: [],
    });
  });

  it('is refused when nothing is chosen, or a choice is not an id', () => {
    expect(problems(DocumentScopeSchema.safeParse({ scope: 'chosen' }))).toEqual([
      'Choose a document or a knowledge base.',
    ]);
    const notAnId = DocumentScopeSchema.safeParse({ scope: 'chosen', documentIds: ['handbook'] });
    expect(notAnId.success).toBe(false);
  });
});
