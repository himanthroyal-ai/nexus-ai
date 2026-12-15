import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AppError, normalizeUntrusted, normalizeUntrustedLine } from '@nexus/core';
import {
  KNOWLEDGE_BASE_LIMIT,
  KnowledgeBaseCreateSchema,
  KnowledgeBaseListSchema,
  KnowledgeBasePatchSchema,
  KnowledgeBaseSchema,
  type KnowledgeBase,
} from '@nexus/shared';
import type { PostgrestError } from '@supabase/postgrest-js';
import type { Tables, TablesUpdate } from '../db/database.types';
import { dbFailure } from '../db/errors';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { requireUser, type AuthOptions } from '../middleware/auth';
import type { AuthedEnv } from '../types';
import { BEARER, errorContent, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

const FIELDS = 'id, name, description, created_at, updated_at' as const;
const COLUMNS = `${FIELDS}, knowledge_base_documents(document_id)` as const;
type KnowledgeBaseRow = Pick<
  Tables<'knowledge_bases'>,
  'id' | 'name' | 'description' | 'created_at' | 'updated_at'
> & { knowledge_base_documents: { document_id: string }[] };

export const KNOWLEDGE_BASE_NOT_FOUND = 'That knowledge base isn’t here. It may have been deleted.';
export const MEMBER_NOT_FOUND = 'That knowledge base or document isn’t here.';
export const KNOWLEDGE_BASE_LIMIT_REACHED =
  `You can make up to ${String(KNOWLEDGE_BASE_LIMIT)} knowledge bases. Delete one to make ` +
  'another.';

const IdParams = z.object({ id: z.uuid() });
const MemberParams = z.object({ id: z.uuid(), documentId: z.uuid() });

const knowledgeBaseResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: KnowledgeBaseSchema } },
});

export const listKnowledgeBasesRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Knowledge bases'],
  summary: 'Your knowledge bases',
  description: 'Named groups of documents, to search together; the most recently changed first.',
  security: BEARER,
  responses: {
    200: {
      description: 'The knowledge bases, and the most one person may make.',
      content: { 'application/json': { schema: KnowledgeBaseListSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const createKnowledgeBaseRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Knowledge bases'],
  summary: 'Make a knowledge base',
  security: BEARER,
  request: {
    body: {
      content: { 'application/json': { schema: KnowledgeBaseCreateSchema } },
      required: true,
    },
  },
  responses: {
    201: knowledgeBaseResponse('The new knowledge base, empty.'),
    ...SIGNED_IN_ERRORS,
    409: { description: 'The most knowledge bases one person may make.', content: errorContent },
  },
});

export const updateKnowledgeBaseRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Knowledge bases'],
  summary: 'Rename or describe a knowledge base',
  security: BEARER,
  request: {
    params: IdParams,
    body: {
      content: { 'application/json': { schema: KnowledgeBasePatchSchema } },
      required: true,
    },
  },
  responses: {
    200: knowledgeBaseResponse('The knowledge base after the change.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const deleteKnowledgeBaseRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Knowledge bases'],
  summary: 'Delete a knowledge base',
  description: 'Its documents stay.',
  security: BEARER,
  request: { params: IdParams },
  responses: { 204: { description: 'Deleted.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

export const addDocumentRoute = createRoute({
  method: 'put',
  path: '/{id}/documents/{documentId}',
  tags: ['Knowledge bases'],
  summary: 'Put a document in a knowledge base',
  description: 'A document can be in several. Putting it in one it is already in changes nothing.',
  security: BEARER,
  request: { params: MemberParams },
  responses: { 204: { description: 'It is in.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

export const removeDocumentRoute = createRoute({
  method: 'delete',
  path: '/{id}/documents/{documentId}',
  tags: ['Knowledge bases'],
  summary: 'Take a document out of a knowledge base',
  description: 'The document itself stays.',
  security: BEARER,
  request: { params: MemberParams },
  responses: { 204: { description: 'It is out.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

function toKnowledgeBase(row: KnowledgeBaseRow): KnowledgeBase {
  return KnowledgeBaseSchema.parse({
    id: row.id,
    name: row.name,
    description: row.description,
    documentIds: row.knowledge_base_documents.map((member) => member.document_id),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

function cleanName(value: string): string {
  const name = normalizeUntrustedLine(value);
  if (name === '') throw new AppError('bad_request', 'Give the knowledge base a name.');
  return name;
}

function cleanDescription(value: string | null | undefined): string | null {
  const description = normalizeUntrusted(value ?? '').trim();
  return description === '' ? null : description;
}

function knowledgeBaseFailure(error: PostgrestError, status: number): Error {
  if (error.message === 'knowledge_base_limit_reached') {
    return new AppError('conflict', KNOWLEDGE_BASE_LIMIT_REACHED);
  }
  return dbFailure(error, status, { notFound: KNOWLEDGE_BASE_NOT_FOUND });
}

/**
 * /api/v1/knowledge-bases: named groups of documents (DATABASE_DESIGN §3.4). Everything runs
 * with the caller's token: Row Level Security keeps each person to their own, and a knowledge
 * base can only hold its owner's documents.
 */
export function knowledgeBaseRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(listKnowledgeBasesRoute, async (c) => {
    const { user } = c.var;
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('knowledge_bases')
      .select(COLUMNS)
      .order('updated_at', { ascending: false })
      .order('id')
      .order('added_at', { referencedTable: 'knowledge_base_documents' })
      .order('document_id', { referencedTable: 'knowledge_base_documents' })
      .limit(KNOWLEDGE_BASE_LIMIT);
    if (error) throw dbFailure(error, status);
    return c.json({ knowledgeBases: data.map(toKnowledgeBase), limit: KNOWLEDGE_BASE_LIMIT }, 200);
  });

  app.openapi(createKnowledgeBaseRoute, async (c) => {
    const { user } = c.var;
    const body = c.req.valid('json');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('knowledge_bases')
      .insert({ name: cleanName(body.name), description: cleanDescription(body.description) })
      .select(COLUMNS)
      .single();
    if (error) throw knowledgeBaseFailure(error, status);
    return c.json(toKnowledgeBase(data), 201);
  });

  app.openapi(updateKnowledgeBaseRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const patch = c.req.valid('json');
    const values: TablesUpdate<'knowledge_bases'> = {};
    if (patch.name !== undefined) values.name = cleanName(patch.name);
    if (patch.description !== undefined) values.description = cleanDescription(patch.description);
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('knowledge_bases')
      .update(values)
      .eq('id', id)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw knowledgeBaseFailure(error, status);
    if (!data) throw new AppError('not_found', KNOWLEDGE_BASE_NOT_FOUND);
    return c.json(toKnowledgeBase(data), 200);
  });

  app.openapi(deleteKnowledgeBaseRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('knowledge_bases')
      .delete()
      .eq('id', id)
      .select('id');
    if (error) throw knowledgeBaseFailure(error, status);
    if (data.length === 0) throw new AppError('not_found', KNOWLEDGE_BASE_NOT_FOUND);
    return c.body(null, 204);
  });

  app.openapi(addDocumentRoute, async (c) => {
    const { user } = c.var;
    const { id, documentId } = c.req.valid('param');
    const db = userDb(c.env, user.accessToken);
    const { error, status } = await db
      .from('knowledge_base_documents')
      .insert({ knowledge_base_id: id, document_id: documentId });
    // Someone else's knowledge base or document fails the foreign keys: not found.
    if (error && error.code !== '23505') {
      throw dbFailure(error, status, { notFound: MEMBER_NOT_FOUND });
    }
    if (error) {
      // Already in it, which holds the request's aim, but only if the link is the caller's.
      // The key on the pair is checked before the owner, so someone else's existing link
      // collides too; answering 204 would tell the caller it exists.
      const found = await db
        .from('knowledge_base_documents')
        .select('document_id')
        .eq('knowledge_base_id', id)
        .eq('document_id', documentId);
      if (found.error) throw dbFailure(found.error, found.status);
      if (found.data.length === 0) throw new AppError('not_found', MEMBER_NOT_FOUND);
    }
    return c.body(null, 204);
  });

  app.openapi(removeDocumentRoute, async (c) => {
    const { user } = c.var;
    const { id, documentId } = c.req.valid('param');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('knowledge_base_documents')
      .delete()
      .eq('knowledge_base_id', id)
      .eq('document_id', documentId)
      .select('document_id');
    if (error) throw dbFailure(error, status, { notFound: MEMBER_NOT_FOUND });
    if (data.length === 0) throw new AppError('not_found', MEMBER_NOT_FOUND);
    return c.body(null, 204);
  });

  return app;
}
