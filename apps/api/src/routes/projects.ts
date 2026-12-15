import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { AppError, normalizeUntrustedLine } from '@nexus/core';
import {
  PROJECT_LIMIT,
  ProjectCreateSchema,
  ProjectListSchema,
  ProjectPatchSchema,
  ProjectSchema,
  type Project,
} from '@nexus/shared';
import type { PostgrestError } from '@supabase/postgrest-js';
import type { Tables } from '../db/database.types';
import { dbFailure } from '../db/errors';
import { userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { requireUser, type AuthOptions } from '../middleware/auth';
import type { AuthedEnv } from '../types';
import { BEARER, errorContent, NOT_FOUND, SIGNED_IN_ERRORS } from './responses';

// Each project's chats are counted by the database, under the caller's own policies.
const COLUMNS = 'id, name, created_at, updated_at, conversations(count)' as const;
type ProjectRow = Pick<Tables<'projects'>, 'id' | 'name' | 'created_at' | 'updated_at'> & {
  conversations: { count: number }[];
};

export const PROJECT_NOT_FOUND = 'That project isn’t here. It may have been deleted.';
export const PROJECT_LIMIT_REACHED = `You can make up to ${String(PROJECT_LIMIT)} projects. Delete one to make another.`;

const IdParams = z.object({ id: z.uuid() });

const projectResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: ProjectSchema } },
});

export const listProjectsRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Projects'],
  summary: 'Your projects',
  description: 'Named groups of chats, by name, each with how many chats it holds.',
  security: BEARER,
  responses: {
    200: {
      description: 'The projects, and the most one person may make.',
      content: { 'application/json': { schema: ProjectListSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const createProjectRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Projects'],
  summary: 'Make a project',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: ProjectCreateSchema } }, required: true },
  },
  responses: {
    201: projectResponse('The new project, with no chats yet.'),
    ...SIGNED_IN_ERRORS,
    409: { description: 'The most projects one person may make.', content: errorContent },
  },
});

export const updateProjectRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Projects'],
  summary: 'Rename a project',
  security: BEARER,
  request: {
    params: IdParams,
    body: { content: { 'application/json': { schema: ProjectPatchSchema } }, required: true },
  },
  responses: {
    200: projectResponse('The project after the change.'),
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const deleteProjectRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Projects'],
  summary: 'Delete a project',
  description: 'Its chats stay, and go back to Personal; so do its knowledge bases.',
  security: BEARER,
  request: { params: IdParams },
  responses: { 204: { description: 'Deleted.' }, ...SIGNED_IN_ERRORS, ...NOT_FOUND },
});

function toProject(row: ProjectRow): Project {
  return ProjectSchema.parse({
    id: row.id,
    name: row.name,
    chatCount: row.conversations[0]?.count ?? 0,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

function cleanName(value: string): string {
  const name = normalizeUntrustedLine(value);
  if (name === '') throw new AppError('bad_request', 'Give the project a name.');
  return name;
}

function projectFailure(error: PostgrestError, status: number): Error {
  if (error.message === 'project_limit_reached') {
    return new AppError('conflict', PROJECT_LIMIT_REACHED);
  }
  return dbFailure(error, status, { notFound: PROJECT_NOT_FOUND });
}

/**
 * /api/v1/projects: named groups of chats (DATABASE_DESIGN §3.1). Everything runs with the
 * caller's token, so Row Level Security keeps each person to their own. A chat moves into a
 * project with PATCH /conversations/{id}; the composite foreign key allows only its owner's.
 */
export function projectRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(listProjectsRoute, async (c) => {
    const { user } = c.var;
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('projects')
      .select(COLUMNS)
      .order('name')
      .order('id')
      .limit(PROJECT_LIMIT);
    if (error) throw dbFailure(error, status);
    return c.json({ projects: data.map(toProject), limit: PROJECT_LIMIT }, 200);
  });

  app.openapi(createProjectRoute, async (c) => {
    const { user } = c.var;
    const body = c.req.valid('json');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('projects')
      .insert({ name: cleanName(body.name) })
      .select(COLUMNS)
      .single();
    if (error) throw projectFailure(error, status);
    return c.json(toProject(data), 201);
  });

  app.openapi(updateProjectRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('projects')
      .update({ name: cleanName(body.name) })
      .eq('id', id)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw projectFailure(error, status);
    if (!data) throw new AppError('not_found', PROJECT_NOT_FOUND);
    return c.json(toProject(data), 200);
  });

  app.openapi(deleteProjectRoute, async (c) => {
    const { user } = c.var;
    const { id } = c.req.valid('param');
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('projects')
      .delete()
      .eq('id', id)
      .select('id');
    if (error) throw projectFailure(error, status);
    if (data.length === 0) throw new AppError('not_found', PROJECT_NOT_FOUND);
    return c.body(null, 204);
  });

  return app;
}
