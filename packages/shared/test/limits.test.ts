import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CreateConversationSchema,
  DOCUMENT_MIME_TYPES,
  DocumentChunkBatchSchema,
  DocumentCreateSchema,
  DocumentScopeSchema,
  KnowledgeBaseCreateSchema,
  KnowledgeBasePatchSchema,
  MemoryPatchSchema,
  OnboardingRequestSchema,
  PreferencesPatchSchema,
  ProfilePatchSchema,
  ProjectCreateSchema,
  SendMessageSchema,
  TERMS_VERSION,
  UpdateConversationSchema,
} from '../src';

/*
 * Every limit the request schemas set (Phase 10, task 10): each is taken at its limit and one
 * past it. The Worker parses every body with these schemas before a route runs
 * (apps/api/test/hostile-requests.test.ts), so a limit loosened here is loosened there.
 */

const ID = '0b6a3c1e-8f2d-4c5b-9a7e-1d2c3b4a5f60';
const ids = (count: number) =>
  Array.from({ length: count }, (_, n) => ID.slice(0, -4) + String(n).padStart(4, '0'));
const text = (length: number) => 'x'.repeat(length);

function document(change: Record<string, unknown>) {
  return {
    title: 'Notes',
    filename: 'notes.pdf',
    mimeType: DOCUMENT_MIME_TYPES[0],
    sizeBytes: 1000,
    sha256: 'a'.repeat(64),
    parser: 'pdfjs',
    pageCount: 1,
    language: 'en',
    ftsConfig: 'english',
    chunkCount: 1,
    tokenCount: 10,
    ...change,
  };
}

const passage = (content = 'Text') => ({
  ordinal: 0,
  content,
  tokenCount: 1,
  pageStart: null,
  pageEnd: null,
  headingPath: null,
  charStart: 0,
  charEnd: content.length,
});

interface Limit {
  name: string;
  schema: z.ZodType;
  at: unknown;
  over: unknown;
}

const LIMITS: Limit[] = [
  {
    name: 'a message: 32,000 characters',
    schema: SendMessageSchema,
    at: { content: text(32_000), parentId: null },
    over: { content: text(32_001), parentId: null },
  },
  {
    name: 'a message: 4 pictures',
    schema: SendMessageSchema,
    at: { content: 'Hi', parentId: null, attachments: ids(4) },
    over: { content: 'Hi', parentId: null, attachments: ids(5) },
  },
  {
    name: 'a message: 25 documents chosen',
    schema: SendMessageSchema,
    at: { content: 'Hi', parentId: null, documents: { scope: 'chosen', documentIds: ids(25) } },
    over: { content: 'Hi', parentId: null, documents: { scope: 'chosen', documentIds: ids(26) } },
  },
  {
    name: 'a message: 50 knowledge bases chosen',
    schema: DocumentScopeSchema,
    at: { scope: 'chosen', knowledgeBaseIds: ids(50) },
    over: { scope: 'chosen', knowledgeBaseIds: ids(51) },
  },
  {
    name: 'a new conversation: a title of 200 characters',
    schema: CreateConversationSchema,
    at: { title: text(200) },
    over: { title: text(201) },
  },
  {
    name: 'a renamed conversation: a title of 200 characters',
    schema: UpdateConversationSchema,
    at: { title: text(200) },
    over: { title: text(201) },
  },
  {
    name: 'a conversation: a model id of 128 characters',
    schema: UpdateConversationSchema,
    at: { modelPreference: text(128) },
    over: { modelPreference: text(129) },
  },
  {
    name: 'custom instructions: 4,000 characters',
    schema: PreferencesPatchSchema,
    at: { customInstructions: text(4000) },
    over: { customInstructions: text(4001) },
  },
  {
    name: 'the default model: 128 characters',
    schema: PreferencesPatchSchema,
    at: { defaultModel: text(128) },
    over: { defaultModel: text(129) },
  },
  {
    name: 'the display name: 80 characters',
    schema: ProfilePatchSchema,
    at: { displayName: text(80) },
    over: { displayName: text(81) },
  },
  {
    name: 'the time zone: 64 characters',
    schema: ProfilePatchSchema,
    at: { timezone: 'A' + text(63) },
    over: { timezone: 'A' + text(64) },
  },
  {
    name: 'onboarding: a Turnstile token of 2,048 characters',
    schema: OnboardingRequestSchema,
    at: {
      turnstileToken: text(2048),
      confirmAdult: true,
      termsVersion: TERMS_VERSION,
      allowTrainingProviders: false,
    },
    over: {
      turnstileToken: text(2049),
      confirmAdult: true,
      termsVersion: TERMS_VERSION,
      allowTrainingProviders: false,
    },
  },
  {
    name: 'a project: a name of 120 characters',
    schema: ProjectCreateSchema,
    at: { name: text(120) },
    over: { name: text(121) },
  },
  {
    name: 'a knowledge base: a name of 120 characters',
    schema: KnowledgeBaseCreateSchema,
    at: { name: text(120) },
    over: { name: text(121) },
  },
  {
    name: 'a new knowledge base: a description of 2,000 characters',
    schema: KnowledgeBaseCreateSchema,
    at: { name: 'Notes', description: text(2000) },
    over: { name: 'Notes', description: text(2001) },
  },
  {
    name: 'a knowledge base: a description of 2,000 characters',
    schema: KnowledgeBasePatchSchema,
    at: { description: text(2000) },
    over: { description: text(2001) },
  },
  {
    name: 'a memory: 500 characters',
    schema: MemoryPatchSchema,
    at: { content: text(500) },
    over: { content: text(501) },
  },
  {
    name: 'a document: 20 MB',
    schema: DocumentCreateSchema,
    at: document({ sizeBytes: 20 * 1024 * 1024 }),
    over: document({ sizeBytes: 20 * 1024 * 1024 + 1 }),
  },
  {
    name: 'a document: 500 pages',
    schema: DocumentCreateSchema,
    at: document({ pageCount: 500 }),
    over: document({ pageCount: 501 }),
  },
  {
    name: 'a document: a title of 300 characters',
    schema: DocumentCreateSchema,
    at: document({ title: text(300) }),
    over: document({ title: text(301) }),
  },
  {
    name: 'a document: a file name of 255 characters',
    schema: DocumentCreateSchema,
    at: document({ filename: text(255) }),
    over: document({ filename: text(256) }),
  },
  {
    name: 'a document: 3,000 passages',
    schema: DocumentCreateSchema,
    at: document({ chunkCount: 3000 }),
    over: document({ chunkCount: 3001 }),
  },
  {
    name: 'passages: 16 a batch',
    schema: DocumentChunkBatchSchema,
    at: { chunks: Array.from({ length: 16 }, () => passage()) },
    over: { chunks: Array.from({ length: 17 }, () => passage()) },
  },
  {
    name: 'a passage: 8,000 characters',
    schema: DocumentChunkBatchSchema,
    at: { chunks: [passage(text(8000))] },
    over: { chunks: [passage(text(8001))] },
  },
];

describe('the limits in the request schemas', () => {
  it.each(LIMITS)('$name', ({ schema, at, over }) => {
    const allowed = schema.safeParse(at);
    expect(allowed.error?.issues ?? []).toEqual([]);
    expect(schema.safeParse(over).success).toBe(false);
  });
});
