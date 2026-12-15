import {
  MEMORY_POLICY,
  passageNumbers,
  ToolError,
  type EmbeddingModel,
  type FoundPassage,
} from '@nexus/core';
import { DOCUMENT_LIMITS, type DocumentScope } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import { postgrest } from '../src/db/client';
import type { SavedMemories, SystemRepo } from '../src/db/system-repo';
import type { DocumentSearch } from '../src/db/turn-repo';
import { KNOWLEDGE_BASE_LIMIT_REACHED } from '../src/routes/knowledge-bases';
import {
  CSV_READ_BYTES,
  CSV_TOO_WIDE,
  csvRows,
  readsUserData,
  toolStores,
  turnTools,
  type ToolStoreOptions,
  type ToolStores,
} from '../src/turn/tools';
import {
  interceptFetch,
  json,
  PROJECT_URL,
  unexpected,
  type RecordedRequest,
} from './helpers/auth';

/*
 * Where the agent's tools read and write (Phase 7): every read and every change to knowledge
 * bases goes to the database as the user, with their own token, so Row Level Security keeps
 * them to their own documents. PostgREST is faked at the HTTP level, to see each query.
 */

const USER_TOKEN = 'Bearer user-token';
const USER = '11111111-1111-4111-8111-111111111111';
const DOCUMENTS = `${PROJECT_URL}/rest/v1/documents`;
const CHUNKS = `${PROJECT_URL}/rest/v1/document_chunks`;
const BASES = `${PROJECT_URL}/rest/v1/knowledge_bases`;
const MEMBERS = `${PROJECT_URL}/rest/v1/knowledge_base_documents`;
const signal = new AbortController().signal;

const documentRow = (id: string, title: string, fields: Record<string, unknown> = {}) => ({
  id,
  title,
  mime_type: 'text/plain',
  language: 'en',
  storage_path: `${USER}/${id}/original`,
  ...fields,
});

const LEASE = documentRow('d1', 'lease');
const EXPENSES = documentRow('d2', 'expenses', { mime_type: 'text/csv' });
const PLAN = documentRow('d3', 'trip plan', { language: 'hi' });

/** The API's own requests to one table, without the others. */
const to = (requests: readonly RecordedRequest[], table: string) =>
  requests.filter((request) => `${request.url.origin}${request.url.pathname}` === table);

function stores(options: Partial<ToolStoreOptions> = {}) {
  const searches: DocumentSearch[] = [];
  const reads: { path: string; length: number }[] = [];
  const saved: Parameters<SystemRepo['saveMemories']>[] = [];
  const result: SavedMemories = { added: 1, reinforced: 0, superseded: 0, refused: [] };
  const built = toolStores({
    db: postgrest(PROJECT_URL, { apikey: 'publishable', authorization: USER_TOKEN }),
    turns: {
      searchDocuments: (search) => {
        searches.push(search);
        return Promise.resolve([found('c1', 'd2', 0.9)]);
      },
    },
    files: {
      readStart: (path, length) => {
        reads.push({ path, length });
        return Promise.resolve(new TextEncoder().encode('item,amount\nrent,16000\nfood,4200\n'));
      },
    },
    system: {
      saveMemories: (...args) => {
        saved.push(args);
        return Promise.resolve(result);
      },
    },
    embedder: embedder(),
    userId: USER,
    source: { conversationId: 'conversation-1', messageId: 'message-1' },
    traceId: 'trace-1',
    now: () => 1_000,
    ...options,
  });
  return { built, searches, reads, saved, result };
}

function embedder(): EmbeddingModel {
  return {
    id: 'test-embedding@3',
    provider: 'workers-ai',
    dimensions: 3,
    embed: (texts) =>
      Promise.resolve({ vectors: texts.map(() => [0.1, 0.2, 0.3]), tokens: 7, neurons: 0 }),
  };
}

function found(chunkId: string, documentId: string, similarity: number): FoundPassage {
  return {
    chunkId,
    documentId,
    documentTitle: 'expenses',
    mimeType: 'text/csv',
    language: 'en',
    ordinal: 0,
    content: 'rent 16000',
    headingPath: null,
    pageStart: null,
    pageEnd: null,
    flagged: false,
    similarity,
  };
}

/** Answers the documents list with `rows`, and anything else as unexpected. */
function listing(rows: readonly unknown[]) {
  return interceptFetch((request) =>
    request.url.href.startsWith(DOCUMENTS) ? json(rows) : unexpected(request),
  );
}

describe('turnTools', () => {
  const fakeStores = (): ToolStores => stores().built;

  it('offers only the tools that read nothing of the user’s when it has no stores', () => {
    const input = { documents: true, memory: true, numbers: passageNumbers() };
    const message = 'What is 12*34? Remember that I like tea.';
    const without = turnTools({ ...input, message });
    expect(without.tools.map((tool) => tool.name)).toEqual(['calculator']);

    const withStores = turnTools({ ...input, message, stores: fakeStores() });
    expect(withStores.tools.map((tool) => tool.name).sort()).toEqual([
      'calculator',
      'save_memory',
      'search_documents',
      'summarize_document',
    ]);
  });

  it('keeps the tools a run was offered when it carries on', () => {
    const tools = turnTools({
      message: '',
      documents: false,
      memory: true,
      numbers: passageNumbers(),
      stores: fakeStores(),
      names: ['save_memory', 'calculator'],
    });
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual(['calculator', 'save_memory']);
  });

  it('counts a run as reading the user’s data when a tool reads their documents', () => {
    const offered = (message: string, documents: boolean) =>
      turnTools({
        message,
        documents,
        memory: true,
        numbers: passageNumbers(),
        stores: fakeStores(),
      });
    expect(readsUserData(offered('What does the lease say?', true))).toBe(true);
    expect(readsUserData(offered('What is 12*34? Remember that I like tea.', false))).toBe(false);
  });
});

describe('toolStores: documents', () => {
  it('lists the ready documents as the user, newest first, once a request', async () => {
    const requests = listing([LEASE, EXPENSES]);
    const { built } = stores();

    const listed = await built.documents.list(signal);
    await built.documents.list(signal);
    await built.csv.list(signal);

    expect(listed).toEqual([
      { id: 'd1', title: 'lease', mimeType: 'text/plain' },
      { id: 'd2', title: 'expenses', mimeType: 'text/csv' },
    ]);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.headers.get('authorization')).toBe(USER_TOKEN);
    expect(request?.url.searchParams.get('status')).toBe('eq.ready');
    expect(request?.url.searchParams.get('order')).toBe('created_at.desc');
    expect(request?.url.searchParams.get('limit')).toBe('500');
    expect(request?.url.searchParams.has('id')).toBe(false);
  });

  it('keeps to the chosen documents and those of the chosen knowledge bases', async () => {
    const requests = interceptFetch((request) => {
      if (request.url.href.startsWith(MEMBERS))
        return json([{ document_id: 'd3' }, { document_id: 'd1' }]);
      if (request.url.href.startsWith(DOCUMENTS)) return json([LEASE, PLAN]);
      return unexpected(request);
    });
    const scope: DocumentScope = {
      scope: 'chosen',
      documentIds: ['d1'],
      knowledgeBaseIds: ['kb1'],
    };
    const { built } = stores({ scope });

    expect((await built.documents.list(signal)).map((ref) => ref.id)).toEqual(['d1', 'd3']);
    expect(to(requests, MEMBERS)[0]?.url.searchParams.get('knowledge_base_id')).toBe('in.(kb1)');
    // Each document once, though it is chosen and in a chosen knowledge base too.
    expect(to(requests, DOCUMENTS)[0]?.url.searchParams.get('id')).toBe('in.(d1,d3)');
  });

  it('asks nothing when the chosen scope names nothing', async () => {
    const requests = interceptFetch(unexpected);
    const scope: DocumentScope = { scope: 'chosen', documentIds: [], knowledgeBaseIds: [] };
    const { built } = stores({ scope });

    expect(await built.documents.list(signal)).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('asks again after a list failed, rather than keeping the failure', async () => {
    let calls = 0;
    interceptFetch((request) => {
      if (!request.url.href.startsWith(DOCUMENTS)) return unexpected(request);
      calls += 1;
      return calls === 1
        ? json({ code: 'XX000', message: 'boom', details: null, hint: null }, { status: 500 })
        : json([LEASE]);
    });
    const { built } = stores();

    await expect(built.documents.list(signal)).rejects.toThrow();
    expect(await built.documents.list(signal)).toHaveLength(1);
  });

  it('reads a document’s passages in order, with how many it has', async () => {
    const requests = interceptFetch((request) => {
      if (request.url.href.startsWith(DOCUMENTS)) return json([PLAN]);
      if (!request.url.href.startsWith(CHUNKS)) return unexpected(request);
      return json(
        [
          {
            id: 'c1',
            ordinal: 0,
            content: 'Day 1',
            heading_path: 'Plan',
            page_start: 1,
            page_end: 1,
            flagged: false,
          },
          {
            id: 'c2',
            ordinal: 1,
            content: 'Day 2',
            heading_path: null,
            page_start: 2,
            page_end: 2,
            flagged: true,
          },
        ],
        { headers: { 'content-range': '0-1/9' } },
      );
    });
    const { built } = stores();

    const read = await built.documents.read(
      { id: 'd3', title: 'trip plan', mimeType: 'text/plain' },
      2,
      signal,
    );

    expect(read.total).toBe(9);
    expect(
      read.passages.map((passage) => [passage.chunkId, passage.flagged, passage.language]),
    ).toEqual([
      ['c1', false, 'hi'],
      ['c2', true, 'hi'],
    ]);
    const [chunks] = to(requests, CHUNKS);
    expect(chunks?.url.searchParams.get('document_id')).toBe('eq.d3');
    expect(chunks?.url.searchParams.get('order')).toBe('ordinal.asc');
    expect(chunks?.url.searchParams.get('limit')).toBe('2');
    expect(chunks?.headers.get('prefer')).toContain('count=exact');
    expect(chunks?.headers.get('authorization')).toBe(USER_TOKEN);
  });

  it('searches only the documents a call names, and records the embedding it made', async () => {
    interceptFetch(unexpected);
    const { built, searches } = stores({ reranker: undefined });

    const search = await built.documents.search('rent in March', ['d2'], signal);

    expect(searches).toHaveLength(1);
    expect(searches[0]).toMatchObject({
      text: 'rent in March',
      scope: { scope: 'chosen', documentIds: ['d2'], knowledgeBaseIds: [] },
      query: { vector: [0.1, 0.2, 0.3], model: 'test-embedding@3' },
    });
    expect(search.passages.map((passage) => passage.chunkId)).toEqual(['c1']);
    expect(built.sideCalls).toEqual([
      expect.objectContaining({ purpose: 'embed', model: 'test-embedding@3', inputTokens: 7 }),
    ]);
  });

  it('searches the turn’s own scope when a call names no documents', async () => {
    interceptFetch(unexpected);
    const scope: DocumentScope = { scope: 'chosen', documentIds: ['d1'], knowledgeBaseIds: [] };
    const { built, searches } = stores({ scope, embedder: undefined });

    await built.documents.search('deposit', undefined, signal);

    expect(searches[0]?.scope).toEqual(scope);
    expect(searches[0]?.query).toBeUndefined();
    expect(built.sideCalls).toEqual([]);
  });
});

describe('toolStores: CSV files', () => {
  it('lists only CSV files, and reads the start of one from Storage', async () => {
    listing([LEASE, EXPENSES]);
    const { built, reads } = stores();

    const files = await built.csv.list(signal);
    expect(files.map((file) => file.id)).toEqual(['d2']);
    const read = await built.csv.read(
      { id: 'd2', title: 'expenses', mimeType: 'text/csv' },
      signal,
    );

    expect(reads).toEqual([{ path: `${USER}/d2/original`, length: CSV_READ_BYTES + 1 }]);
    expect(read).toEqual({
      rows: [
        ['item', 'amount'],
        ['rent', '16000'],
        ['food', '4200'],
      ],
      truncated: false,
    });
  });

  it('says so when a CSV file’s original isn’t kept', async () => {
    listing([{ ...EXPENSES, storage_path: null }]);
    const { built, reads } = stores();

    const read = built.csv.read({ id: 'd2', title: 'expenses', mimeType: 'text/csv' }, signal);

    await expect(read).rejects.toThrow(ToolError);
    await expect(read).rejects.toThrow("This CSV file's original isn't kept");
    expect(reads).toEqual([]);
  });
});

describe('csvRows', () => {
  it('keeps whole rows of a file cut at the bytes it may read, and says it was cut', () => {
    const row = `item,${'x'.repeat(1_000)}\n`;
    const text = `name,notes\n${row.repeat(Math.ceil(CSV_READ_BYTES / row.length) + 10)}`;
    const { rows, truncated } = csvRows(new TextEncoder().encode(text));

    expect(truncated).toBe(true);
    expect(rows.length).toBeLessThan(CSV_READ_BYTES / row.length + 1);
    expect(rows.at(-1)).toEqual(['item', 'x'.repeat(1_000)]);
  });

  it('keeps at most the rows a CSV file may have', () => {
    const limit = DOCUMENT_LIMITS.maxCsvRows;
    const text = `n\n${'1\n'.repeat(limit)}`;
    const { rows, truncated } = csvRows(new TextEncoder().encode(text));

    expect(rows).toHaveLength(limit);
    expect(truncated).toBe(true);
  });

  it('refuses a file wider than the browser lets anyone add, however its rows are spelled', () => {
    const width = DOCUMENT_LIMITS.maxCsvColumns;
    const wide = (columns: number) => Array.from({ length: columns }, (_, i) => `c${String(i)}`);
    const at = (text: string) => () => csvRows(new TextEncoder().encode(text));

    // The widest file allowed is read.
    expect(csvRows(new TextEncoder().encode(`${wide(width).join(',')}\n`)).rows[0]).toHaveLength(
      width,
    );
    // One column more, in the header, in a later row, with another delimiter, or quoted.
    expect(at(`${wide(width + 1).join(',')}\n`)).toThrow(new ToolError(CSV_TOO_WIDE));
    expect(at(`a,b\n1,2\n${wide(width + 1).join(',')}\n`)).toThrow(CSV_TOO_WIDE);
    expect(at(`${wide(width + 1).join('\t')}\n`)).toThrow(CSV_TOO_WIDE);
    expect(
      at(
        `${wide(width + 1)
          .map((cell) => `"${cell}"`)
          .join(',')}\n`,
      ),
    ).toThrow(CSV_TOO_WIDE);
    // A row of a million cells.
    expect(at('a,'.repeat(CSV_READ_BYTES / 2))).toThrow(CSV_TOO_WIDE);
  });

  it('reads a small file whole, finding its delimiter', () => {
    expect(csvRows(new TextEncoder().encode('a;b\n1;2\n\n'))).toEqual({
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
      truncated: false,
    });
  });
});

describe('toolStores: memories', () => {
  const memory = { kind: 'preference', content: 'Prefers window seats' } as const;

  it('saves a memory the user asked for, embedded, through the server', async () => {
    interceptFetch(unexpected);
    const { built, saved } = stores();

    expect(await built.memories.save(memory, signal)).toBe('added');

    expect(saved).toEqual([
      [
        USER,
        { conversationId: 'conversation-1', messageId: 'message-1' },
        'test-embedding@3',
        [
          {
            action: 'add',
            kind: 'preference',
            content: 'Prefers window seats',
            importance: 0.8,
            confidence: 1,
            vector: [0.1, 0.2, 0.3],
          },
        ],
        MEMORY_POLICY.duplicateSimilarity,
        true,
      ],
    ]);
    expect(built.sideCalls).toEqual([
      expect.objectContaining({ purpose: 'embed', provider: 'workers-ai', inputTokens: 7 }),
    ]);
  });

  it('says what the server did with it', async () => {
    interceptFetch(unexpected);
    const outcome = async (result: Partial<SavedMemories>) => {
      const { built, result: answer } = stores();
      Object.assign(answer, { added: 0, ...result });
      return built.memories.save(memory, signal);
    };

    expect(await outcome({ reinforced: 1 })).toBe('reinforced');
    expect(await outcome({ refused: ['limit'] })).toBe('full');
    await expect(outcome({ refused: ['memory_off'] })).rejects.toThrow(
      "Not saved: the user's memory is off.",
    );
    await expect(outcome({ refused: ['sensitive'] })).rejects.toThrow(
      'save_memories refused the memory: sensitive',
    );
  });

  it('saves nothing without a model to embed it', async () => {
    interceptFetch(unexpected);
    const { built, saved } = stores({ embedder: undefined });

    await expect(built.memories.save(memory, signal)).rejects.toThrow(ToolError);
    expect(saved).toEqual([]);
  });
});

describe('toolStores: knowledge bases', () => {
  const kb = (id: string, name: string, documents: readonly string[]) => ({
    id,
    name,
    knowledge_base_documents: documents.map((document_id) => ({ document_id })),
  });

  it('makes a knowledge base as the user, named safely, and adds the documents', async () => {
    const requests = interceptFetch((request) => {
      if (request.method === 'POST' && request.url.href.startsWith(BASES)) {
        return json({ id: 'kb-new', name: 'Flat' }, { status: 201 });
      }
      if (request.method === 'POST' && request.url.href.startsWith(MEMBERS)) {
        return new Response(null, { status: 201 });
      }
      return unexpected(request);
    });
    const { built } = stores();
    const zeroWidth = String.fromCodePoint(0x200b);

    const base = await built.knowledgeBases.add(
      { create: ` Fl${zeroWidth}at\n` },
      ['d1', 'd2'],
      signal,
    );

    expect(base).toEqual({ id: 'kb-new', name: 'Flat', documentIds: ['d1', 'd2'] });
    const [created] = to(requests, BASES);
    expect(JSON.parse(created?.body ?? '')).toEqual({ name: 'Flat' });
    expect(created?.headers.get('authorization')).toBe(USER_TOKEN);
    const [members] = to(requests, MEMBERS);
    expect(JSON.parse(members?.body ?? '')).toEqual([
      { knowledge_base_id: 'kb-new', document_id: 'd1' },
      { knowledge_base_id: 'kb-new', document_id: 'd2' },
    ]);
    expect(members?.url.searchParams.get('on_conflict')).toBe('knowledge_base_id,document_id');
    expect(members?.headers.get('prefer')).toContain('resolution=ignore-duplicates');
  });

  it('adds only the documents not in it yet, then reads the list again', async () => {
    let lists = 0;
    const requests = interceptFetch((request) => {
      if (request.method === 'GET' && request.url.href.startsWith(BASES)) {
        lists += 1;
        return json([kb('kb1', 'Taxes', lists === 1 ? ['d1'] : ['d1', 'd2'])]);
      }
      if (request.method === 'POST' && request.url.href.startsWith(MEMBERS)) {
        return new Response(null, { status: 201 });
      }
      return unexpected(request);
    });
    const { built } = stores();

    const base = await built.knowledgeBases.add({ id: 'kb1' }, ['d1', 'd2'], signal);

    expect(base).toEqual({ id: 'kb1', name: 'Taxes', documentIds: ['d1', 'd2'] });
    expect(JSON.parse(to(requests, MEMBERS)[0]?.body ?? '')).toEqual([
      { knowledge_base_id: 'kb1', document_id: 'd2' },
    ]);
    expect((await built.knowledgeBases.knowledgeBases(signal))[0]?.documentIds).toEqual([
      'd1',
      'd2',
    ]);
    expect(lists).toBe(2);
  });

  it('changes nothing when every document is in it already', async () => {
    const requests = interceptFetch((request) =>
      request.method === 'GET' && request.url.href.startsWith(BASES)
        ? json([kb('kb1', 'Taxes', ['d1'])])
        : unexpected(request),
    );
    const { built } = stores();

    expect(await built.knowledgeBases.add({ id: 'kb1' }, ['d1'], signal)).toEqual({
      id: 'kb1',
      name: 'Taxes',
      documentIds: ['d1'],
    });
    expect(to(requests, MEMBERS)).toEqual([]);
  });

  it('says so when the user has as many knowledge bases as they may', async () => {
    interceptFetch((request) =>
      request.method === 'POST' && request.url.href.startsWith(BASES)
        ? json(
            { code: 'P0001', message: 'knowledge_base_limit_reached', details: null, hint: null },
            { status: 400 },
          )
        : unexpected(request),
    );
    const { built } = stores();

    await expect(built.knowledgeBases.add({ create: 'One more' }, ['d1'], signal)).rejects.toThrow(
      `Not done: ${KNOWLEDGE_BASE_LIMIT_REACHED}`,
    );
  });

  it('says so when the knowledge base is gone', async () => {
    interceptFetch((request) =>
      request.method === 'GET' && request.url.href.startsWith(BASES)
        ? json([])
        : unexpected(request),
    );
    const { built } = stores();

    await expect(built.knowledgeBases.add({ id: 'kb-gone' }, ['d1'], signal)).rejects.toThrow(
      'That knowledge base is no longer there.',
    );
  });

  it('offers every document of the user’s to add, whatever the chat’s scope', async () => {
    const requests = listing([LEASE, EXPENSES, PLAN]);
    const scope: DocumentScope = { scope: 'chosen', documentIds: ['d1'], knowledgeBaseIds: [] };
    const { built } = stores({ scope });

    expect((await built.knowledgeBases.documents(signal)).map((ref) => ref.id)).toEqual([
      'd1',
      'd2',
      'd3',
    ]);
    expect(requests[0]?.url.searchParams.has('id')).toBe(false);
  });
});
