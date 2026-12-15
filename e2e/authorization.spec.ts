import { randomUUID } from 'node:crypto';
import { test as base, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { ConversationSchema, ErrorEnvelopeSchema, TERMS_VERSION } from '@nexus/shared';
import { answerText, only, postStream, send } from './support/stream';
import {
  completeOnboarding,
  createTestUser,
  deleteTestUser,
  localSupabase,
  type TestUser,
} from './support/supabase';

/*
 * Another user's ids, on every route (Phase 10, task 2): the Worker against the real local
 * database. User A owns one of everything; user B, signed in properly, sends A's ids to every
 * route that takes an id, from the API's own OpenAPI document, so a route added later is
 * covered (or fails here until it is). Each must answer exactly as for an id that doesn't
 * exist, so B can't even learn that A's thing is there. Ids in request bodies are tried too.
 * Afterwards A's data is unchanged.
 */

interface Operation {
  parameters?: { name: string; in: string }[];
  requestBody?: { required?: boolean; content: Record<string, { schema?: Schema }> };
}
interface Schema {
  $ref?: string;
  type?: string | string[];
  format?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
}
interface OpenApiDocument {
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Schema> };
}

/** What A owns. */
interface Owned {
  project: string;
  conversation: string;
  userMessage: string;
  answer: string;
  run: string;
  memory: string;
  document: string;
  knowledgeBase: string;
  attachment: string;
}

const PUBLIC_ROUTES = new Set(['GET /api/v1/health']);
/**
 * Routes that answer the same for any id, as they only reach the caller's own things: stopping
 * asks the caller's own runner for that conversation (one per user and conversation), which has
 * nothing to stop.
 */
const SAME_FOR_ANY_ID = new Set(['POST /api/v1/conversations/{id}/stop']);
/** The word in A's things: anything that shows it to B gives A's data away. */
const SECRET = 'alphasecret';

const test = base.extend<{ alice: TestUser; bob: TestUser }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  alice: async ({}, use) => {
    const user = await createTestUser('alice');
    await completeOnboarding(user, TERMS_VERSION);
    await use(user);
    await deleteTestUser(user);
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright fixtures must destructure.
  bob: async ({}, use) => {
    const user = await createTestUser('bob');
    await completeOnboarding(user, TERMS_VERSION);
    await use(user);
    await deleteTestUser(user);
  },
});

const as = (user: TestUser) => ({ authorization: user.bearer });

/** Adds rows with the secret key, for what the API only makes after a model or an upload. */
async function insertRow(table: string, row: Record<string, unknown>): Promise<string> {
  const { url, secretKey } = localSupabase();
  const response = await fetch(`${url}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      apikey: secretKey,
      'content-type': 'application/json',
      prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  });
  if (!response.ok)
    throw new Error(`${table}: ${String(response.status)} ${await response.text()}`);
  const [created] = (await response.json()) as { id?: string }[];
  return created?.id ?? '';
}

async function created(response: APIResponse): Promise<string> {
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** One of everything, owned by `user`, its text carrying `word`. */
async function ownOneOfEverything(
  request: APIRequestContext,
  origin: string,
  user: TestUser,
  word: string,
): Promise<Owned> {
  const project = await created(
    await request.post('/api/v1/projects', { headers: as(user), data: { name: `${word} work` } }),
  );
  const conversationResponse = await request.post('/api/v1/conversations', {
    headers: as(user),
    data: { title: `${word} chat`, projectId: project },
  });
  expect(conversationResponse.status()).toBe(201);
  const conversation = ConversationSchema.parse(await conversationResponse.json()).id;
  const arrivals = await send(origin, user, conversation, `Tell me about ${word}`);
  const [meta] = only(arrivals, 'meta');
  if (!meta) throw new Error('The turn sent no meta event');
  expect(answerText(arrivals).length).toBeGreaterThan(0);

  const knowledgeBase = await created(
    await request.post('/api/v1/knowledge-bases', {
      headers: as(user),
      data: { name: `${word} base` },
    }),
  );
  const document = await insertRow('documents', {
    owner_id: user.id,
    title: `${word} notes`,
    filename: 'notes.txt',
    mime_type: 'text/plain',
    size_bytes: 20,
    sha256: randomUUID().replaceAll('-', '').repeat(2),
    status: 'ready',
    chunk_count: 1,
  });
  await insertRow('document_chunks', {
    owner_id: user.id,
    document_id: document,
    ordinal: 0,
    content: `${word} runs quickly`,
  });
  await insertRow('knowledge_base_documents', {
    owner_id: user.id,
    knowledge_base_id: knowledgeBase,
    document_id: document,
  });
  const memory = await insertRow('memory_items', {
    owner_id: user.id,
    kind: 'fact',
    content: `${word} likes tea`,
  });
  const attachmentId = randomUUID();
  const attachment = await insertRow('attachments', {
    id: attachmentId,
    owner_id: user.id,
    storage_path: `${user.id}/${attachmentId}/image.png`,
    mime_type: 'image/png',
    size_bytes: 10,
    status: 'ready',
    width: 1,
    height: 1,
    ready_at: new Date().toISOString(),
  });
  const run = await insertRow('agent_runs', {
    owner_id: user.id,
    conversation_id: conversation,
    message_id: meta.assistantMessageId,
    goal: `${word} sums`,
    status: 'awaiting_approval',
  });
  return {
    project,
    conversation,
    userMessage: meta.userMessageId,
    answer: meta.assistantMessageId,
    run,
    memory,
    document,
    knowledgeBase,
    attachment,
  };
}

/** The id to put in each path parameter, from the thing the route is about. */
function pathFor(template: string, owned: Owned, second: Owned = owned): string {
  const resource = /^\/api\/v1\/([\w-]+)\//.exec(template)?.[1];
  const byResource: Record<string, string> = {
    projects: owned.project,
    conversations: owned.conversation,
    documents: owned.document,
    'knowledge-bases': owned.knowledgeBase,
    memories: owned.memory,
    attachments: owned.attachment,
  };
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const id =
      name === 'id'
        ? byResource[resource ?? '']
        : { messageId: second.answer, runId: second.run, documentId: second.document }[name];
    if (id === undefined) throw new Error(`No id for {${name}} in ${template}: add it here`);
    return id;
  });
}

/** A body each route accepts, so a refusal comes from the id and not from the body. */
const BODIES: Record<string, unknown> = {
  'PATCH /api/v1/projects/{id}': { name: 'taken' },
  'PATCH /api/v1/conversations/{id}': { title: 'taken' },
  'POST /api/v1/conversations/{id}/messages': { content: 'hello', parentId: null },
  'POST /api/v1/conversations/{id}/messages/{messageId}/regenerate': {},
  'POST /api/v1/conversations/{id}/runs/{runId}': { decision: 'approve' },
  'PUT /api/v1/conversations/{id}/messages/{messageId}/feedback': { rating: 'up' },
  'PATCH /api/v1/documents/{id}': { title: 'taken' },
  'POST /api/v1/documents/{id}/chunks': {
    chunks: [
      {
        ordinal: 0,
        content: 'taken',
        tokenCount: 1,
        pageStart: null,
        pageEnd: null,
        headingPath: null,
        charStart: 0,
        charEnd: 5,
      },
    ],
  },
  'PATCH /api/v1/knowledge-bases/{id}': { name: 'taken' },
  'PATCH /api/v1/memories/{id}': { content: 'taken' },
};

async function call(
  request: APIRequestContext,
  user: TestUser,
  method: string,
  path: string,
  body: unknown,
) {
  const send = () =>
    request.fetch(path, {
      method,
      headers: as(user),
      ...(body === undefined ? {} : { data: body }),
    });
  let response = await send();
  // At most 10 answers a minute per user (SECURITY §8), counted before the id is looked up:
  // wait for the next minute rather than compare a refusal for speed.
  for (let tries = 0; response.status() === 429 && tries < 2; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    response = await send();
  }
  const text = await response.text();
  const parsed = ErrorEnvelopeSchema.safeParse(JSON.parse(text || 'null'));
  return {
    status: response.status(),
    error: parsed.success ? `${parsed.data.error.code}: ${parsed.data.error.message}` : null,
    text,
  };
}

/** A's data as A's export shows it, without what changes by itself (times, usage). */
async function exportOf(request: APIRequestContext, user: TestUser): Promise<unknown> {
  const response = await request.get('/api/v1/me/export', { headers: as(user) });
  expect(response.status()).toBe(200);
  return JSON.parse(await response.text(), (key, value: unknown) =>
    /(_at|At|exported|usage|sessions)$/u.test(key) ? undefined : value,
  ) as unknown;
}

function resolve(schema: Schema | undefined, doc: OpenApiDocument): Schema | undefined {
  if (schema?.$ref === undefined) return schema;
  return doc.components?.schemas?.[schema.$ref.replace('#/components/schemas/', '')];
}

/** The body fields that hold ids (uuids, or lists of them), as dotted paths. */
function idFields(schema: Schema | undefined, doc: OpenApiDocument, prefix = ''): string[] {
  const resolved = resolve(schema, doc);
  if (resolved === undefined) return [];
  const isId = (s: Schema | undefined) => resolve(s, doc)?.format === 'uuid';
  const variants = [
    ...(resolved.anyOf ?? []),
    ...(resolved.oneOf ?? []),
    ...(resolved.allOf ?? []),
  ];
  return [
    ...Object.entries(resolved.properties ?? {}).flatMap(([name, child]) => {
      const options = [child, ...(resolve(child, doc)?.anyOf ?? [])];
      const here = options.some((option) => isId(option) || isId(resolve(option, doc)?.items))
        ? [prefix + name]
        : [];
      return [...here, ...idFields(child, doc, `${prefix}${name}.`)];
    }),
    ...variants.flatMap((variant) => idFields(variant, doc, prefix)),
  ];
}

test.describe('another user’s ids', () => {
  // Long enough to wait out the per-minute limit on answers twice.
  test.describe.configure({ timeout: 300_000 });

  test('every route that takes an id answers B as if A’s thing did not exist', async ({
    request,
    alice,
    bob,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? '').origin;
    const a = await ownOneOfEverything(request, origin, alice, SECRET);
    const b = await ownOneOfEverything(request, origin, bob, 'bravo');
    const nobody: Owned = {
      project: randomUUID(),
      conversation: randomUUID(),
      userMessage: randomUUID(),
      answer: randomUUID(),
      run: randomUUID(),
      memory: randomUUID(),
      document: randomUUID(),
      knowledgeBase: randomUUID(),
      attachment: randomUUID(),
    };
    const before = await exportOf(request, alice);
    expect(JSON.stringify(before)).toContain(SECRET);

    const doc = (await (await request.get('/api/v1/openapi.json')).json()) as OpenApiDocument;
    const routes = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, operation]) => ({
        key: `${method.toUpperCase()} ${path}`,
        method: method.toUpperCase(),
        path,
        operation,
      })),
    );
    const withIds = routes.filter(({ key, path }) => !PUBLIC_ROUTES.has(key) && path.includes('{'));
    expect(withIds.length).toBeGreaterThanOrEqual(27);

    const leaks: string[] = [];
    for (const route of withIds) {
      if (route.operation.requestBody?.required === true && !(route.key in BODIES)) {
        throw new Error(`Add a body for ${route.key}`);
      }
      const body = BODIES[route.key];
      // All of A's ids; and, where a route takes two, B's own first and A's second.
      const attempts = [
        { name: 'A’s', path: pathFor(route.path, a), nobodys: pathFor(route.path, nobody) },
        ...((route.path.match(/\{/g) ?? []).length > 1
          ? [
              {
                name: 'B’s and A’s',
                path: pathFor(route.path, b, a),
                nobodys: pathFor(route.path, b, nobody),
              },
            ]
          : []),
      ];
      for (const attempt of attempts) {
        const answer = await call(request, bob, route.method, attempt.path, body);
        const control = await call(request, bob, route.method, attempt.nobodys, body);
        const expected = SAME_FOR_ANY_ID.has(route.key) ? control.status : 404;
        if (
          answer.status !== expected ||
          answer.status !== control.status ||
          answer.error !== control.error ||
          (answer.status < 300 && answer.text !== control.text) ||
          answer.text.includes(SECRET)
        ) {
          leaks.push(
            `${route.key} with ${attempt.name} ids: ${String(answer.status)} ${String(answer.error)}` +
              ` (an id of nobody's: ${String(control.status)} ${String(control.error)})`,
          );
        }
      }
    }
    expect(leaks).toEqual([]);
    expect(await exportOf(request, alice)).toEqual(before);
  });

  test('ids of A’s in a request body are refused, or find nothing', async ({
    request,
    alice,
    bob,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? '').origin;
    const a = await ownOneOfEverything(request, origin, alice, SECRET);
    const b = await ownOneOfEverything(request, origin, bob, 'bravo');
    const before = await exportOf(request, alice);

    // Every id a body can carry, from the OpenAPI document, is tried below.
    const doc = (await (await request.get('/api/v1/openapi.json')).json()) as OpenApiDocument;
    const fields = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods).flatMap(([method, operation]) =>
        Object.values(operation.requestBody?.content ?? {}).flatMap((content) =>
          idFields(content.schema, doc).map((field) => `${method.toUpperCase()} ${path} ${field}`),
        ),
      ),
    );
    const tried = [
      'POST /api/v1/conversations projectId',
      'PATCH /api/v1/conversations/{id} projectId',
      'PATCH /api/v1/conversations/{id} activeLeafId',
      'POST /api/v1/conversations/{id}/messages parentId',
      'POST /api/v1/conversations/{id}/messages attachments',
      'POST /api/v1/conversations/{id}/messages documents.documentIds',
      'POST /api/v1/conversations/{id}/messages documents.knowledgeBaseIds',
      'POST /api/v1/conversations/{id}/messages/{messageId}/regenerate documents.documentIds',
      'POST /api/v1/conversations/{id}/messages/{messageId}/regenerate documents.knowledgeBaseIds',
    ];
    expect(new Set(fields)).toEqual(new Set(tried));

    // One at a time: a conversation answers one message at a time.
    const refusals = [];
    for (const [method, path, body] of [
      ['POST', '/api/v1/conversations', { projectId: a.project }],
      ['PATCH', `/api/v1/conversations/${b.conversation}`, { projectId: a.project }],
      ['PATCH', `/api/v1/conversations/${b.conversation}`, { activeLeafId: a.answer }],
      [
        'POST',
        `/api/v1/conversations/${b.conversation}/messages`,
        { content: 'hello', parentId: a.answer },
      ],
      [
        'POST',
        `/api/v1/conversations/${b.conversation}/messages`,
        { content: 'hello', parentId: b.answer, attachments: [a.attachment] },
      ],
    ] as const) {
      refusals.push(await call(request, bob, method, path, body));
    }
    expect(refusals.map(({ status, error }) => `${String(status)} ${String(error)}`)).toEqual([
      '404 not_found: The project does not exist.',
      '404 not_found: The project does not exist.',
      '404 not_found: That message is not in this conversation.',
      '404 not_found: The answer you replied to is not in this conversation.',
      '404 not_found: A picture this message sends isn’t here: it may not have finished ' +
        'uploading, or it was deleted. Attach it again.',
    ]);
    for (const refusal of refusals) expect(refusal.text).not.toContain(SECRET);

    // Documents chosen by id: B's answer finds nothing of A's, from A's document or base.
    for (const documents of [
      { scope: 'chosen', documentIds: [a.document], knowledgeBaseIds: [] },
      { scope: 'chosen', documentIds: [], knowledgeBaseIds: [a.knowledgeBase] },
    ]) {
      const asked = await postStream(
        origin,
        bob,
        `/api/v1/conversations/${b.conversation}/messages`,
        {
          content: 'What does the document say?',
          parentId: b.answer,
          documents,
        },
      );
      expect(JSON.stringify(asked.map(({ event }) => event))).not.toContain(SECRET);
      const regenerated = await postStream(
        origin,
        bob,
        `/api/v1/conversations/${b.conversation}/messages/${b.answer}/regenerate`,
        { documents },
      );
      expect(JSON.stringify(regenerated.map(({ event }) => event))).not.toContain(SECRET);
    }

    expect(await exportOf(request, alice)).toEqual(before);
  });
});
