import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { AppError } from '@nexus/core';
import {
  ConversationPageSchema,
  ConversationSchema,
  CreateConversationSchema,
  UpdateConversationSchema,
  type Conversation,
  type UpdateConversation,
} from '@nexus/shared';
import { z } from 'zod';
import type { Tables, TablesUpdate } from '../db/database.types';
import { dbFailure } from '../db/errors';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { requireUser, type AuthOptions } from '../middleware/auth';
import type { AuthedEnv } from '../types';
import { BEARER, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

const COLUMNS =
  'id, title, pinned, archived_at, project_id, model_preference, created_at, updated_at';

type ConversationRow = Pick<
  Tables<'conversations'>,
  | 'id'
  | 'title'
  | 'pinned'
  | 'archived_at'
  | 'project_id'
  | 'model_preference'
  | 'created_at'
  | 'updated_at'
>;

const NOT_FOUND_MESSAGE = 'Conversation not found.';
const PROJECT_NOT_FOUND = 'The project does not exist.';

function toConversation(row: ConversationRow): Conversation {
  return {
    id: row.id,
    title: row.title,
    pinned: row.pinned,
    archived: row.archived_at !== null,
    projectId: row.project_id,
    modelPreference: row.model_preference,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function toUpdate(patch: UpdateConversation): TablesUpdate<'conversations'> {
  // Unset fields stay undefined and are left out of the JSON body, so they do not change.
  return {
    title: patch.title,
    pinned: patch.pinned,
    project_id: patch.projectId,
    model_preference: patch.modelPreference,
    archived_at:
      patch.archived === undefined ? undefined : patch.archived ? new Date().toISOString() : null,
  };
}

// ── Keyset pagination ───────────────────────────────────────────────────────────────────────
// A cursor is the last row's position in the sidebar order (pinned desc, updated_at desc,
// id desc). It keeps Postgres's microsecond timestamp, which a JavaScript Date would round.
const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}:\d{2}|Z)$/;
const CursorSchema = z.tuple([z.boolean(), z.string().regex(PG_TIMESTAMP), z.uuid()]);
type Cursor = z.infer<typeof CursorSchema>;

function encodeCursor(row: ConversationRow): string {
  const json = JSON.stringify([row.pinned, row.updated_at, row.id] satisfies Cursor);
  return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeCursor(cursor: string): Cursor {
  try {
    const json = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'));
    return CursorSchema.parse(JSON.parse(json));
  } catch {
    throw new AppError('bad_request', 'The cursor is invalid. Start again from the first page.');
  }
}

/** PostgREST `or` filter for the rows after a cursor. Every value in it was validated above. */
function rowsAfter([pinned, updatedAt, id]: Cursor): string {
  const sameGroup =
    `and(pinned.eq.${String(pinned)},updated_at.lt."${updatedAt}"),` +
    `and(pinned.eq.${String(pinned)},updated_at.eq."${updatedAt}",id.lt.${id})`;
  return pinned ? `pinned.eq.false,${sameGroup}` : sameGroup;
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────
const IdParams = z.object({ id: z.uuid() });

const conversationResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: ConversationSchema } },
});

export const listConversationsRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Conversations'],
  summary: 'List conversations',
  description: 'The sidebar, a page at a time: pinned first, then most recently updated.',
  security: BEARER,
  request: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(100).default(30),
      cursor: z.string().max(400).optional(),
      archived: z.enum(['true', 'false']).default('false'),
    }),
  },
  responses: {
    200: {
      description: 'One page of conversations.',
      content: { 'application/json': { schema: ConversationPageSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const createConversationRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Conversations'],
  summary: 'Start a conversation',
  security: BEARER,
  request: {
    body: {
      content: { 'application/json': { schema: CreateConversationSchema } },
      required: true,
    },
  },
  responses: {
    201: conversationResponse('The new conversation.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const getConversationRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Conversations'],
  summary: 'Get a conversation',
  security: BEARER,
  request: { params: IdParams },
  responses: { 200: conversationResponse('The conversation.'), ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

export const updateConversationRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Conversations'],
  summary: 'Rename, pin, archive or move a conversation',
  security: BEARER,
  request: {
    params: IdParams,
    body: {
      content: { 'application/json': { schema: UpdateConversationSchema } },
      required: true,
    },
  },
  responses: {
    200: conversationResponse('The conversation after the change.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const deleteConversationRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Conversations'],
  summary: 'Delete a conversation',
  description: 'Deletes the conversation with all its messages, citations and feedback.',
  security: BEARER,
  request: { params: IdParams },
  responses: { 204: { description: 'Deleted.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

/** /api/v1/conversations. Every query runs with the caller's token, so RLS applies. */
export function conversationRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(listConversationsRoute, async (c) => {
    const { user } = c.var;
    const { limit, cursor, archived } = c.req.valid('query');
    let query = userDb(c.env, user.accessToken)
      .from('conversations')
      .select(COLUMNS)
      .eq('owner_id', user.id);
    query =
      archived === 'true' ? query.not('archived_at', 'is', null) : query.is('archived_at', null);
    if (cursor !== undefined) query = query.or(rowsAfter(decodeCursor(cursor)));

    const { data, error, status } = await query
      .order('pinned', { ascending: false })
      .order('updated_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);
    if (error) throw dbFailure(error, status);

    const page = data.slice(0, limit);
    const last = page.at(-1);
    return c.json(
      {
        items: page.map(toConversation),
        nextCursor: data.length > limit && last ? encodeCursor(last) : null,
      },
      200,
    );
  });

  app.openapi(createConversationRoute, async (c) => {
    const { user } = c.var;
    const body = c.req.valid('json');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('conversations')
      .insert({
        title: body.title ?? '',
        project_id: body.projectId,
        model_preference: body.modelPreference,
      })
      .select(COLUMNS)
      .single();
    // A project id that is not the caller's fails the composite foreign key: "not found".
    if (error) throw dbFailure(error, status, { notFound: PROJECT_NOT_FOUND });
    return c.json(toConversation(data), 201);
  });

  app.openapi(getConversationRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('conversations')
      .select(COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw dbFailure(error, status);
    if (!data) throw new AppError('not_found', NOT_FOUND_MESSAGE);
    return c.json(toConversation(data), 200);
  });

  app.openapi(updateConversationRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('conversations')
      .update(toUpdate(c.req.valid('json')))
      .eq('id', id)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw dbFailure(error, status, { notFound: PROJECT_NOT_FOUND });
    if (!data) throw new AppError('not_found', NOT_FOUND_MESSAGE);
    return c.json(toConversation(data), 200);
  });

  app.openapi(deleteConversationRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { error, status, count } = await userDb(c.env, user.accessToken)
      .from('conversations')
      .delete({ count: 'exact' })
      .eq('id', id);
    if (error) throw dbFailure(error, status);
    if (count === 0) throw new AppError('not_found', NOT_FOUND_MESSAGE);
    return c.body(null, 204);
  });

  return app;
}
