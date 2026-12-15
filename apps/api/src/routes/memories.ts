import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AppError, MEMORY_REFUSED, screenMemory } from '@nexus/core';
import {
  ForgottenSchema,
  MEMORY_LIMIT,
  MemoryItemSchema,
  MemoryListSchema,
  MemoryPatchSchema,
  type MemoryItem,
} from '@nexus/shared';
import type { Tables, TablesUpdate } from '../db/database.types';
import { dbFailure } from '../db/errors';
import { systemRepo } from '../db/system-repo';
import { vectorLiteral } from '../db/turn-repo';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { log, serializeError } from '../log';
import { requireUser, type AuthOptions } from '../middleware/auth';
import { EMBEDDING_TIMEOUT_MS, embedderFor } from '../providers/embeddings';
import type { AuthedEnv } from '../types';
import { BEARER, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

const COLUMNS = 'id, kind, content, pinned, created_at, last_accessed_at, access_count, expires_at';
type MemoryRow = Pick<
  Tables<'memory_items'>,
  | 'id'
  | 'kind'
  | 'content'
  | 'pinned'
  | 'created_at'
  | 'last_accessed_at'
  | 'access_count'
  | 'expires_at'
>;

const NOT_FOUND_MESSAGE = 'That memory isn’t here. It may have been forgotten already.';
export const MEMORY_EDIT_UNAVAILABLE =
  'Memories can’t be changed right now, because NEXUS can’t index them. Try again later.';

const IdParams = z.object({ id: z.uuid() });

const memoryResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: MemoryItemSchema } },
});

export const listMemoriesRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Memories'],
  summary: 'Everything NEXUS remembers about you',
  description:
    'The live memories, pinned ones first, then the newest. Replaced and expired ones are left ' +
    'out. They are listed even while memory is switched off.',
  security: BEARER,
  responses: {
    200: {
      description: 'The memories, and the most one person may keep.',
      content: { 'application/json': { schema: MemoryListSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const updateMemoryRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Memories'],
  summary: 'Edit or pin a memory',
  description:
    'A new text is checked like any memory (no secrets, payment details, ID numbers or contact ' +
    'details) and indexed again, so answers find it by its new meaning.',
  security: BEARER,
  request: {
    params: IdParams,
    body: { content: { 'application/json': { schema: MemoryPatchSchema } }, required: true },
  },
  responses: {
    200: memoryResponse('The memory after the change.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const forgetMemoryRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Memories'],
  summary: 'Forget a memory',
  description: 'Forgets it and the older versions it replaced. The audit log records that one was.',
  security: BEARER,
  request: { params: IdParams },
  responses: { 204: { description: 'Forgotten.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

export const forgetEverythingRoute = createRoute({
  method: 'delete',
  path: '/',
  tags: ['Memories'],
  summary: 'Forget everything',
  description: 'Forgets every memory. The audit log records how many, never what.',
  security: BEARER,
  responses: {
    200: {
      description: 'How many memories were forgotten.',
      content: { 'application/json': { schema: ForgottenSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

function toMemory(row: MemoryRow): MemoryItem {
  return MemoryItemSchema.parse({
    id: row.id,
    kind: row.kind,
    content: row.content,
    pinned: row.pinned,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: row.last_accessed_at && new Date(row.last_accessed_at).toISOString(),
    uses: row.access_count,
    expiresAt: row.expires_at && new Date(row.expires_at).toISOString(),
  });
}

export const TOO_MANY_MEMORY_EDITS =
  'You’re changing memories too quickly. Wait a minute, then try again.';

/**
 * Per user, at most 10 new memory texts a minute (MEMORY_LIMITER in wrangler.jsonc), each
 * indexed from the embedding allowance everyone shares. Pinning or a new kind isn't counted.
 * If the limiter can't be asked, the edit goes ahead: it still needs the user's own memory.
 */
async function checkMemoryEditRate(env: Cloudflare.Env, userId: string, traceId: string) {
  let allowed: boolean;
  try {
    ({ success: allowed } = await env.MEMORY_LIMITER.limit({ key: userId }));
  } catch (error) {
    log('warn', 'memory_edit_rate_unchecked', { traceId, error: serializeError(error) });
    return;
  }
  if (!allowed) {
    log('info', 'memory_edit_rate_limited', { traceId });
    throw new AppError('rate_limited', TOO_MANY_MEMORY_EDITS);
  }
}

/**
 * /api/v1/memories: the memory manager (UI_DESIGN §5). Reads and edits run with the caller's
 * token, so Row Level Security applies; forgetting goes through the server, which records it in
 * the audit log (SECURITY §11).
 */
export function memoryRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(listMemoriesRoute, async (c) => {
    const { user } = c.var;
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('memory_items')
      .select(COLUMNS)
      .is('superseded_by', null)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order('pinned', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id')
      .limit(MEMORY_LIMIT);
    if (error) throw dbFailure(error, status);
    return c.json({ memories: data.map(toMemory), limit: MEMORY_LIMIT }, 200);
  });

  app.openapi(updateMemoryRoute, async (c) => {
    const { user, traceId } = c.var;
    const { id } = c.req.valid('param');
    const patch = c.req.valid('json');
    const db = userDb(c.env, user.accessToken);
    const values: TablesUpdate<'memory_items'> = {};
    if (patch.pinned !== undefined) values.pinned = patch.pinned;
    if (patch.kind !== undefined) values.kind = patch.kind;
    if (patch.content !== undefined) {
      const screened = screenMemory({
        kind: patch.kind ?? 'fact',
        content: patch.content,
        importance: 1,
        confidence: 1,
      });
      if (!screened.ok) throw new AppError('bad_request', MEMORY_REFUSED[screened.reason]);
      const embedder = embedderFor(c.env);
      if (!embedder) throw new AppError('provider_unavailable', MEMORY_EDIT_UNAVAILABLE);
      // A new text is indexed from the embedding allowance everyone shares, so only for a
      // memory that is the caller's and still current, and at most a few times a minute.
      const found = await db
        .from('memory_items')
        .select('id')
        .eq('id', id)
        .is('superseded_by', null)
        .maybeSingle();
      if (found.error) throw dbFailure(found.error, found.status);
      if (!found.data) throw new AppError('not_found', NOT_FOUND_MESSAGE);
      await checkMemoryEditRate(c.env, user.id, traceId);
      let vector: readonly number[] | undefined;
      try {
        const embedded = await embedder.embed(
          [screened.memory.content],
          'document',
          AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
        );
        vector = embedded.vectors[0];
      } catch (error) {
        log('warn', 'memory_not_indexed', { traceId, error: serializeError(error) });
      }
      if (!vector) throw new AppError('provider_unavailable', MEMORY_EDIT_UNAVAILABLE);
      values.content = screened.memory.content;
      values.embedding = vectorLiteral(vector);
      values.embedding_model = embedder.id;
    }

    const { data, error, status } = await db
      .from('memory_items')
      .update(values)
      .eq('id', id)
      .is('superseded_by', null)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw dbFailure(error, status);
    if (!data) throw new AppError('not_found', NOT_FOUND_MESSAGE);
    return c.json(toMemory(data), 200);
  });

  app.openapi(forgetMemoryRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const forgotten = await systemRepo(c.env).forgetMemories(user.id, id);
    if (forgotten === 0) throw new AppError('not_found', NOT_FOUND_MESSAGE);
    return c.body(null, 204);
  });

  app.openapi(forgetEverythingRoute, async (c) => {
    const { user, traceId } = c.var;
    const forgotten = await systemRepo(c.env).forgetMemories(user.id);
    log('info', 'memories_forgotten', { traceId, forgotten });
    return c.json({ forgotten }, 200);
  });

  return app;
}
