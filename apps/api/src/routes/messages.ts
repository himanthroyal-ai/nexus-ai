import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { AppError } from '@nexus/core';
import {
  CheckSchema,
  ContinueRunSchema,
  FeedbackRequestSchema,
  FeedbackSchema,
  MessageListSchema,
  MessageSchema,
  RegenerateSchema,
  SendMessageSchema,
  StopResponseSchema,
  StreamEventSchema,
  type AnswerRun,
  type Feedback,
  type Check,
  type Citation,
  type FeedbackRequest,
  type Message,
  type RunStep,
} from '@nexus/shared';
import { z } from 'zod';
import type { AuthUser } from '../auth/jwt';
import type { Db } from '../db/client';
import type { Json, Tables } from '../db/database.types';
import { dbFailure } from '../db/errors';
import { userDb } from '../db/user-db';
import { log, serializeError } from '../log';
import type { TurnAction } from '../turn/turn';
import type { AuthedEnv } from '../types';
import { requestCountry } from './request';
import { BEARER, NOT_FOUND, RUN_REFUSALS, SIGNED_IN_ERRORS, TURN_REFUSALS } from './responses';
import { countedStub } from '../waits';

// One literal string, so postgrest-js can infer the row type from it. The rating is the
// caller's own: Row Level Security shows nobody else's.
const MESSAGE_COLUMNS =
  'id, parent_id, role, content, status, error_code, model, provider, input_tokens, output_tokens, latency_ms, created_at, fallback_from, fallback_reason, checks, message_feedback(rating, reason), message_attachments(position, attachments(id, mime_type, width, height)), message_citations(ordinal, source_type, url, title, quote, verified, document_chunks(document_id, page_start, ordinal), memory_items(id, kind, content)), agent_runs(id, status, created_at, tool_executions(step, kind, tool_id, tool_name, status, summary, action, input, output, error, latency_ms))';
/** The newest messages a conversation shows. Older ones stay saved. */
const MAX_MESSAGES = 500;

type MessageRow = Pick<
  Tables<'messages'>,
  | 'id'
  | 'parent_id'
  | 'role'
  | 'content'
  | 'status'
  | 'error_code'
  | 'model'
  | 'provider'
  | 'input_tokens'
  | 'output_tokens'
  | 'latency_ms'
  | 'created_at'
  | 'fallback_from'
  | 'fallback_reason'
  | 'checks'
> & {
  message_feedback: Pick<Tables<'message_feedback'>, 'rating' | 'reason'> | null;
  /** The images a user message sent. */
  message_attachments: (Pick<Tables<'message_attachments'>, 'position'> & {
    attachments: Pick<Tables<'attachments'>, 'id' | 'mime_type' | 'width' | 'height'> | null;
  })[];
  /**
   * Its sources. A memory's is null once the memory is forgotten; a passage's, with its title
   * and quote, once its document is deleted.
   */
  message_citations: (Pick<
    Tables<'message_citations'>,
    'ordinal' | 'source_type' | 'url' | 'title' | 'quote' | 'verified'
  > & {
    document_chunks: Pick<
      Tables<'document_chunks'>,
      'document_id' | 'page_start' | 'ordinal'
    > | null;
    memory_items: Pick<Tables<'memory_items'>, 'id' | 'kind' | 'content'> | null;
  })[];
  /** The task that wrote an answer, if it used tools. */
  agent_runs: RunRow[];
};

type RunRow = Pick<Tables<'agent_runs'>, 'id' | 'status' | 'created_at'> & {
  tool_executions: Pick<
    Tables<'tool_executions'>,
    | 'step'
    | 'kind'
    | 'tool_id'
    | 'tool_name'
    | 'status'
    | 'summary'
    | 'action'
    | 'input'
    | 'output'
    | 'error'
    | 'latency_ms'
  >[];
};

/** The passages and web pages an answer cites, by their [n] (ARCHITECTURE §9). */
function citationsOf(row: MessageRow): Citation[] {
  return row.message_citations
    .filter((citation) => citation.source_type !== 'memory')
    .sort((a, b) => a.ordinal - b.ordinal)
    .map(({ ordinal, source_type, url, title, quote, verified, document_chunks: passage }) =>
      source_type === 'web' && url !== null
        ? {
            n: ordinal,
            sourceType: 'web',
            title: title ?? '',
            url,
            snippet: quote ?? '',
            verified,
          }
        : {
            n: ordinal,
            sourceType: 'chunk',
            title: title ?? '',
            ...(passage && {
              documentId: passage.document_id,
              ...(passage.page_start !== null && { page: passage.page_start }),
              passage: passage.ordinal,
            }),
            snippet: quote ?? '',
            verified,
          },
    );
}

const SavedChecksSchema = z.object({ items: z.array(CheckSchema) });

/** What was checked in the answer, as saved with it; none for answers saved before. */
function checksOf(saved: Json | null): Check[] {
  const parsed = SavedChecksSchema.safeParse(saved);
  return parsed.success ? parsed.data.items : [];
}

/** An answer's task, with its steps in order. An answer has one; were there more, the newest. */
function runOf(runs: readonly RunRow[]): AnswerRun | null {
  const run = runs.reduce<RunRow | undefined>(
    (newest, candidate) =>
      newest === undefined || candidate.created_at > newest.created_at ? candidate : newest,
    undefined,
  );
  if (!run) return null;
  const steps = [...run.tool_executions].sort((a, b) => a.step - b.step);
  return {
    id: run.id,
    // Parsing the message narrows the statuses, which the database checks.
    status: run.status as AnswerRun['status'],
    steps: steps.map((step): RunStep => ({
      step: step.step,
      kind: step.kind as RunStep['kind'],
      ...(step.kind === 'tool' && { tool: step.tool_id ?? step.tool_name ?? undefined }),
      status: step.status as RunStep['status'],
      ...(step.summary !== null && { summary: step.summary }),
      ...(step.action !== null && { action: step.action }),
      // A step with no arguments saves an empty object: there is nothing to show.
      ...(!isEmptyObject(step.input) && { input: step.input }),
      ...(step.output !== null && { output: step.output }),
      ...(step.error !== null && { error: step.error }),
      ...(step.latency_ms !== null && { latencyMs: step.latency_ms }),
    })),
  };
}

function isEmptyObject(value: Json): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

/** A user message's images, in order. A sent image is always ready, with its size known. */
function imagesOf(row: MessageRow) {
  return [...row.message_attachments]
    .sort((a, b) => a.position - b.position)
    .flatMap(({ attachments: image }) =>
      image
        ? [{ id: image.id, mimeType: image.mime_type, width: image.width, height: image.height }]
        : [],
    );
}

// The database checks role and status; parsing also narrows them to the contract's types.
function toMessage(row: MessageRow): Message {
  const used = row.message_citations
    .filter((citation) => citation.source_type === 'memory')
    .sort((a, b) => a.ordinal - b.ordinal);
  return MessageSchema.parse({
    id: row.id,
    parentId: row.parent_id,
    role: row.role,
    content: row.content,
    images: imagesOf(row),
    status: row.status,
    errorCode: row.error_code,
    model: row.model,
    provider: row.provider,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    latencyMs: row.latency_ms,
    createdAt: new Date(row.created_at).toISOString(),
    feedback: row.message_feedback && {
      rating: row.message_feedback.rating > 0 ? 'up' : 'down',
      reason: row.message_feedback.reason,
    },
    // The database keeps both or neither.
    fallback:
      row.fallback_from === null ? null : { from: row.fallback_from, reason: row.fallback_reason },
    memories: used.flatMap(({ memory_items: memory }) =>
      memory ? [{ id: memory.id, kind: memory.kind, content: memory.content }] : [],
    ),
    forgottenMemories: used.filter((citation) => citation.memory_items === null).length,
    citations: citationsOf(row),
    checks: checksOf(row.checks),
    run: runOf(row.agent_runs),
  });
}

const ANSWER_NOT_FOUND = 'That answer is not in this conversation.';

/** Only answers in the conversation can be rated. Row Level Security hides other users'. */
async function requireAnswer(db: Db, conversationId: string, messageId: string): Promise<void> {
  const { data, error, status } = await db
    .from('messages')
    .select('id')
    .eq('id', messageId)
    .eq('conversation_id', conversationId)
    .eq('role', 'assistant')
    .maybeSingle();
  if (error) throw dbFailure(error, status);
  if (!data) throw new AppError('not_found', ANSWER_NOT_FOUND);
}

/**
 * Saves the caller's rating of an answer, replacing an earlier one. The table allows one rating
 * per user and answer, and users may update only the rating's own columns, so this updates
 * first and inserts when there was nothing to update.
 */
async function saveRating(db: Db, messageId: string, request: FeedbackRequest): Promise<Feedback> {
  const values = { rating: request.rating === 'up' ? 1 : -1, reason: request.reason ?? null };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const updated = await db
      .from('message_feedback')
      .update(values)
      .eq('message_id', messageId)
      .select('id');
    if (updated.error) throw dbFailure(updated.error, updated.status);
    if (updated.data.length > 0) break;
    const inserted = await db.from('message_feedback').insert({ message_id: messageId, ...values });
    if (!inserted.error) break;
    // Another request saved a rating first: update that one instead.
    if (inserted.error.code !== '23505' || attempt > 0) {
      throw dbFailure(inserted.error, inserted.status, { notFound: ANSWER_NOT_FOUND });
    }
  }
  return { rating: request.rating, reason: values.reason };
}

/** The TurnRunner of the caller's conversation: one per user and conversation. */
function turnRunner(env: Cloudflare.Env, userId: string, conversationId: string) {
  return countedStub(
    env.TURN_RUNNER.get(env.TURN_RUNNER.idFromName(`${userId}:${conversationId}`)),
  );
}

export const TOO_FAST_MESSAGE =
  'You’re sending messages too quickly. Wait a minute, then try again.';

/**
 * Per user, at most 10 answers started a minute (TURN_LIMITER in wrangler.jsonc, SECURITY §8),
 * so one person's burst can't use up the models' per-minute limits for everyone. If the limiter
 * can't be asked, the answer goes ahead: the daily caps still hold.
 */
async function checkTurnRate(env: Cloudflare.Env, userId: string, traceId: string) {
  let allowed: boolean;
  try {
    ({ success: allowed } = await env.TURN_LIMITER.limit({ key: userId }));
  } catch (error) {
    log('warn', 'turn_rate_unchecked', { traceId, error: serializeError(error) });
    return;
  }
  if (!allowed) {
    log('info', 'turn_rate_limited', { traceId });
    throw new AppError('rate_limited', TOO_FAST_MESSAGE);
  }
}

async function startTurn(
  env: Cloudflare.Env,
  user: AuthUser,
  traceId: string,
  request: Request,
  conversationId: string,
  action: TurnAction,
): Promise<Response> {
  await checkTurnRate(env, user.id, traceId);
  const response = await turnRunner(env, user.id, conversationId).start({
    conversationId,
    userId: user.id,
    accessToken: user.accessToken,
    traceId,
    action,
    country: requestCountry(request),
  });
  // A copy, so the API's middleware can add its headers.
  return new Response(response.body, response);
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────
const IdParams = z.object({ id: z.uuid() });
const MessageParams = z.object({ id: z.uuid(), messageId: z.uuid() });
const RunParams = z.object({ id: z.uuid(), runId: z.uuid() });

const answerStream = {
  description:
    'The answer, as server-sent events (ARCHITECTURE §6): `meta`, then `delta`s (and ' +
    '`fallback` when another model takes over; for a task that uses tools, a `step` each ' +
    'time one of its steps starts or changes), then `revised` (the saved text, when ' +
    'citations that matched no passage were removed), `citations` and `checks` (answers ' +
    'from documents, and checked numbers), `title` (first answers), `memories`, `usage`, ' +
    '`error` (when the answer failed) and `done`. A task that waits for the user’s decision ' +
    'on a step ends the stream with `approval_required`, and one that carries on in a new ' +
    'request with `continue`, each followed by `done` (paused): POST ' +
    '/conversations/{id}/runs/{runId} carries it on. Each event’s data is one of these ' +
    'objects. A stream that ends without `done` was cut off.',
  content: { 'text/event-stream': { schema: StreamEventSchema } },
};

export const listMessagesRoute = createRoute({
  method: 'get',
  path: '/{id}/messages',
  tags: ['Messages'],
  summary: 'List the messages of a conversation',
  description:
    `Every branch, oldest first (up to the newest ${String(MAX_MESSAGES)} messages), and ` +
    'the last message of the visible branch.',
  security: BEARER,
  request: { params: IdParams },
  responses: {
    200: {
      description: 'The messages.',
      content: { 'application/json': { schema: MessageListSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const sendMessageRoute = createRoute({
  method: 'post',
  path: '/{id}/messages',
  tags: ['Messages'],
  summary: 'Send a message and stream the answer',
  description:
    'Saves the message and streams the answer. To edit a message, send the new text with the ' +
    'edited message’s parent: it becomes a new branch beside the old one. With `documents`, ' +
    'the answer comes from the chosen documents (Docs in the message box), with citations. ' +
    'With `web: true` (Web in the message box), it may search the web and read pages, citing ' +
    'them: each search counts against a daily share. With `research: true` (Web, Research), ' +
    'the answer is researched: a few searches, and the best pages they find read and cited.',
  security: BEARER,
  request: {
    params: IdParams,
    body: { content: { 'application/json': { schema: SendMessageSchema } }, required: true },
  },
  responses: { 200: answerStream, ...SIGNED_IN_ERRORS, ...NOT_FOUND, ...TURN_REFUSALS },
});

export const regenerateRoute = createRoute({
  method: 'post',
  path: '/{id}/messages/{messageId}/regenerate',
  tags: ['Messages'],
  summary: 'Write a new answer to the same question',
  description:
    'Streams a new answer beside the given one, which stays in its branch. The body is ' +
    'optional: with `documents`, the new answer comes from the chosen documents; with ' +
    '`web: true`, it may search the web; with `research: true`, it is researched.',
  security: BEARER,
  request: {
    params: MessageParams,
    body: { content: { 'application/json': { schema: RegenerateSchema } }, required: false },
  },
  responses: { 200: answerStream, ...SIGNED_IN_ERRORS, ...NOT_FOUND, ...TURN_REFUSALS },
});

export const stopRoute = createRoute({
  method: 'post',
  path: '/{id}/stop',
  tags: ['Messages'],
  summary: 'Stop the answer being written',
  description:
    'Stops the answer and returns once what was written is saved, so the next message can be ' +
    'sent at once. Closing the answer stream has the same effect.',
  security: BEARER,
  request: { params: IdParams },
  responses: {
    200: {
      description: 'Whether an answer was being written.',
      content: { 'application/json': { schema: StopResponseSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const continueRunRoute = createRoute({
  method: 'post',
  path: '/{id}/runs/{runId}',
  tags: ['Messages'],
  summary: 'Carry on an answer’s task',
  description:
    'Carries on the task writing an answer, and streams the rest of the answer. A task that ' +
    'waits for the user’s decision on a step (`approval_required`) needs `decision`: ' +
    '`approve` runs that step exactly as shown, `deny` skips it. A task that paused because ' +
    'its request had done what it could (`continue`) carries on without one.',
  security: BEARER,
  request: {
    params: RunParams,
    body: { content: { 'application/json': { schema: ContinueRunSchema } }, required: false },
  },
  responses: { 200: answerStream, ...SIGNED_IN_ERRORS, ...NOT_FOUND, ...RUN_REFUSALS },
});

export const rateAnswerRoute = createRoute({
  method: 'put',
  path: '/{id}/messages/{messageId}/feedback',
  tags: ['Messages'],
  summary: 'Rate an answer',
  description: 'Replaces an earlier rating of the answer. A down rating may say why.',
  security: BEARER,
  request: {
    params: MessageParams,
    body: { content: { 'application/json': { schema: FeedbackRequestSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The saved rating.',
      content: { 'application/json': { schema: FeedbackSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

export const clearRatingRoute = createRoute({
  method: 'delete',
  path: '/{id}/messages/{messageId}/feedback',
  tags: ['Messages'],
  summary: 'Remove the rating of an answer',
  security: BEARER,
  request: { params: MessageParams },
  responses: {
    204: { description: 'The answer has no rating now.' },
    ...SIGNED_IN_ERRORS,
    ...NOT_FOUND,
  },
});

/** Messages and turns, inside /api/v1/conversations (behind requireUser). */
export function registerMessageRoutes(app: OpenAPIHono<AuthedEnv>): void {
  app.openapi(listMessagesRoute, async (c) => {
    const { id } = c.req.valid('param');
    const db = userDb(c.env, c.var.user.accessToken);
    const [conversation, messages] = await Promise.all([
      db.from('conversations').select('active_leaf_id').eq('id', id).maybeSingle(),
      db
        .from('messages')
        .select(MESSAGE_COLUMNS)
        .eq('conversation_id', id)
        .in('role', ['user', 'assistant'])
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MAX_MESSAGES),
    ]);
    if (conversation.error) throw dbFailure(conversation.error, conversation.status);
    if (!conversation.data) throw new AppError('not_found', 'Conversation not found.');
    if (messages.error) throw dbFailure(messages.error, messages.status);
    return c.json(
      {
        conversationId: id,
        activeLeafId: conversation.data.active_leaf_id,
        messages: messages.data.reverse().map(toMessage),
      },
      200,
    );
  });

  app.openapi(sendMessageRoute, (c) => {
    const { id } = c.req.valid('param');
    const { content, parentId, attachments, documents, web, research } = c.req.valid('json');
    return startTurn(c.env, c.var.user, c.var.traceId, c.req.raw, id, {
      kind: 'send',
      content,
      parentId,
      attachments,
      documents,
      web,
      research,
    });
  });

  app.openapi(regenerateRoute, (c) => {
    const { id, messageId } = c.req.valid('param');
    // Without a body: an empty object, not checked against the schema.
    const { documents, web, research } = RegenerateSchema.parse(c.req.valid('json'));
    return startTurn(c.env, c.var.user, c.var.traceId, c.req.raw, id, {
      kind: 'regenerate',
      assistantId: messageId,
      documents,
      web,
      research,
    });
  });

  app.openapi(continueRunRoute, async (c) => {
    const { id, runId } = c.req.valid('param');
    // Without a body: an empty object, not checked against the schema.
    const { decision } = ContinueRunSchema.parse(c.req.valid('json'));
    const { user, traceId } = c.var;
    await checkTurnRate(c.env, user.id, traceId);
    const response = await turnRunner(c.env, user.id, id).resume({
      conversationId: id,
      userId: user.id,
      accessToken: user.accessToken,
      traceId,
      runId,
      decision,
      country: requestCountry(c.req.raw),
    });
    // A copy, so the API's middleware can add its headers.
    return new Response(response.body, response);
  });

  app.openapi(stopRoute, async (c) => {
    const { id } = c.req.valid('param');
    const stopped = await turnRunner(c.env, c.var.user.id, id).stop();
    return c.json({ stopped }, 200);
  });

  app.openapi(rateAnswerRoute, async (c) => {
    const { id, messageId } = c.req.valid('param');
    const db = userDb(c.env, c.var.user.accessToken);
    await requireAnswer(db, id, messageId);
    return c.json(await saveRating(db, messageId, c.req.valid('json')), 200);
  });

  app.openapi(clearRatingRoute, async (c) => {
    const { id, messageId } = c.req.valid('param');
    const db = userDb(c.env, c.var.user.accessToken);
    await requireAnswer(db, id, messageId);
    const { error, status } = await db
      .from('message_feedback')
      .delete()
      .eq('message_id', messageId);
    if (error) throw dbFailure(error, status);
    return c.body(null, 204);
  });
}
