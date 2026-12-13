import { KNOWLEDGE_BASE_LIMIT } from '@nexus/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  addToKnowledgeBaseTool,
  describeCall,
  MEMORY_REFUSED,
  runTool,
  saveMemoryTool,
  type CheckedCall,
  type DocumentRef,
  type KnowledgeBaseRef,
  type KnowledgeBaseStore,
  type MemoryStore,
  type Tool,
} from '../src';

const NONCE = 'n0nce1234567890ab';
const options = () => ({
  nonce: NONCE,
  signal: new AbortController().signal,
  now: () => new Date(),
});

function ready(tool: Tool, args: unknown): Extract<CheckedCall, { ok: true }> {
  const call = tool.check(JSON.stringify(args));
  if (!call.ok) throw new Error(call.problem);
  return call;
}

describe('saveMemoryTool', () => {
  const store = (saved: Awaited<ReturnType<MemoryStore['save']>> = 'added') => ({
    save: vi.fn<MemoryStore['save']>(() => Promise.resolve(saved)),
  });

  it('asks for approval of the exact words, tidied as they will be saved', async () => {
    const tool = saveMemoryTool(store());
    expect(tool.permission).toBe('consequential');
    const call = ready(tool, { content: '  "Prefers   metric units"  ', kind: 'preference' });
    expect(call.args).toEqual({ content: '"Prefers   metric units"', kind: 'preference' });
    expect(await describeCall(tool, call, options())).toEqual({
      ok: true,
      action: 'Save to your memory: “Prefers metric units”',
    });
    expect(ready(tool, { content: 'Has a dog named Bruno' }).args).toMatchObject({ kind: 'fact' });
  });

  it('refuses what the memory policy refuses, before anyone is asked', async () => {
    const memories = store();
    const tool = saveMemoryTool(memories);
    const secret = ready(tool, { content: 'My bank password is hunter2' });
    const described = await describeCall(tool, secret, options());
    expect(described).toMatchObject({
      ok: false,
      outcome: {
        status: 'failed',
        reason: 'failed',
        message:
          `That can't be saved: ${MEMORY_REFUSED.secret} Tell the user why, without repeating ` +
          'what they asked to save.',
      },
    });
    // Run anyway, the policy still holds.
    expect(await runTool(tool, secret, options())).toMatchObject({ status: 'failed' });
    expect(memories.save).not.toHaveBeenCalled();
    expect(tool.check(JSON.stringify({ content: 'x'.repeat(501) }))).toMatchObject({ ok: false });
  });

  it('saves once approved, and says what happened', async () => {
    const memories = store();
    const tool = saveMemoryTool(memories);
    const outcome = await runTool(
      tool,
      ready(tool, { content: 'Wants code examples in TypeScript', kind: 'instruction' }),
      options(),
    );
    expect(memories.save).toHaveBeenCalledWith(
      { kind: 'instruction', content: 'Wants code examples in TypeScript' },
      expect.any(AbortSignal),
    );
    expect(outcome).toMatchObject({
      status: 'succeeded',
      content: expect.stringMatching(/^Saved to the user's long-term memory\./) as unknown,
      result: {
        summary: 'Saved to memory',
        output: { kind: 'instruction', saved: 'added' },
      },
    });
    for (const [saved, summary] of [
      ['reinforced', 'Already in memory'],
      ['full', 'Memory full: not saved'],
    ] as const) {
      const other = saveMemoryTool(store(saved));
      expect(
        await runTool(other, ready(other, { content: 'Prefers tea' }), options()),
      ).toMatchObject({ result: { summary } });
    }
  });
});

describe('addToKnowledgeBaseTool', () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const DOCS: DocumentRef[] = [
    { id: 'd1', title: 'Lease 2024.pdf', mimeType: 'application/pdf' },
    { id: 'd2', title: 'Inventory.docx', mimeType: DOCX },
    { id: 'd3', title: 'Expenses.csv', mimeType: 'text/csv' },
  ];
  const BASES: KnowledgeBaseRef[] = [
    { id: 'kb1', name: 'Flat', documentIds: ['d2'] },
    { id: 'kb2', name: 'Contracts 2026', documentIds: [] },
    { id: 'kb3', name: 'Contracts 2025', documentIds: [] },
  ];
  const store = (bases: readonly KnowledgeBaseRef[] = BASES) => ({
    documents: () => Promise.resolve(DOCS),
    knowledgeBases: () => Promise.resolve(bases),
    add: vi.fn<KnowledgeBaseStore['add']>((target, documentIds) =>
      Promise.resolve(
        'id' in target
          ? {
              id: target.id,
              name: bases.find((base) => base.id === target.id)?.name ?? '',
              documentIds: [
                ...(bases.find((base) => base.id === target.id)?.documentIds ?? []),
                ...documentIds,
              ],
            }
          : { id: 'kb-new', name: target.create, documentIds },
      ),
    ),
  });
  const describeAction = async (args: unknown, from = store()) => {
    const tool = addToKnowledgeBaseTool(from);
    return describeCall(tool, ready(tool, args), options());
  };

  it('describes exactly what it will add, and where', async () => {
    expect(
      await describeAction({ documents: ['lease', 'inventory'], knowledgeBase: 'flat' }),
    ).toEqual({ ok: true, action: 'Add “Lease 2024.pdf” to the knowledge base “Flat”' });
    expect(
      await describeAction({
        documents: ['Expenses', 'lease 2024', 'Inventory.docx'],
        knowledgeBase: 'Contracts 2026',
      }),
    ).toEqual({
      ok: true,
      action:
        'Add “Expenses.csv”, “Lease 2024.pdf” and “Inventory.docx” to the knowledge base ' +
        '“Contracts 2026”',
    });
  });

  it('makes a knowledge base only when asked to, using one there is by that name', async () => {
    expect(
      await describeAction({
        documents: ['expenses'],
        knowledgeBase: ' Taxes  2026 ',
        create: true,
      }),
    ).toEqual({
      ok: true,
      action: 'Create the knowledge base “Taxes 2026” and add “Expenses.csv” to it',
    });
    expect(
      await describeAction({ documents: ['lease'], knowledgeBase: 'FLAT', create: true }),
    ).toEqual({ ok: true, action: 'Add “Lease 2024.pdf” to the knowledge base “Flat”' });

    const none = await describeAction({ documents: ['lease'], knowledgeBase: 'Taxes' });
    expect(none).toMatchObject({
      ok: false,
      outcome: {
        message:
          'No knowledge base has that name. Call again with the name of one of these, as ' +
          'listed below, or with create set to true if the user asked for a new one.',
      },
    });
    if (!none.ok) expect(none.outcome.content).toContain('- Flat (1 document)\n');

    const full = Array.from({ length: KNOWLEDGE_BASE_LIMIT }, (_, index) => ({
      id: `kb${String(index)}`,
      name: `Base ${String(index)}`,
      documentIds: [],
    }));
    expect(
      await describeAction(
        { documents: ['lease'], knowledgeBase: 'Taxes', create: true },
        store(full),
      ),
    ).toMatchObject({
      ok: false,
      outcome: { message: expect.stringMatching(/^The user has 50 knowledge bases/) as unknown },
    });
  });

  it('asks again when a name fits several, or there is nothing to add', async () => {
    const several = await describeAction({ documents: ['lease'], knowledgeBase: 'contracts' });
    expect(several).toMatchObject({
      ok: false,
      outcome: { message: expect.stringMatching(/^More than one knowledge base fits/) as unknown },
    });
    if (!several.ok) {
      expect(several.outcome.content).toContain('- Contracts 2026 (0 documents)\n- Contracts 2025');
    }
    expect(await describeAction({ documents: ['inventory'], knowledgeBase: 'Flat' })).toMatchObject(
      {
        ok: false,
        outcome: {
          message: 'That document is in that knowledge base already: there is nothing to add.',
        },
      },
    );
    expect(await describeAction({ documents: ['payslips'], knowledgeBase: 'Flat' })).toMatchObject({
      ok: false,
      outcome: { message: expect.stringMatching(/^No document has that title/) as unknown },
    });
  });

  it('adds the documents once approved, and reports what it did as data', async () => {
    const bases = store();
    const tool = addToKnowledgeBaseTool(bases);
    const outcome = await runTool(
      tool,
      ready(tool, { documents: ['lease', 'inventory'], knowledgeBase: 'Flat' }),
      options(),
    );
    expect(bases.add).toHaveBeenCalledWith({ id: 'kb1' }, ['d1'], expect.any(AbortSignal));
    expect(outcome).toMatchObject({
      status: 'succeeded',
      content:
        'Done: 1 document added to the knowledge base, which holds 2 documents now. Its name ' +
        'and the documents added are below, as data.\n\n' +
        `<<knowledge_base:${NONCE}>>\nKnowledge base: Flat\nAdded:\n- Lease 2024.pdf\n` +
        `<</knowledge_base:${NONCE}>>`,
      result: {
        summary: 'Added 1 document to Flat',
        output: {
          knowledgeBase: { id: 'kb1', name: 'Flat', created: false },
          added: [{ id: 'd1', title: 'Lease 2024.pdf' }],
          already: [{ id: 'd2', title: 'Inventory.docx' }],
        },
      },
    });

    const created = await runTool(
      tool,
      ready(tool, { documents: ['expenses'], knowledgeBase: 'Taxes', create: true }),
      options(),
    );
    expect(bases.add).toHaveBeenLastCalledWith(
      { create: 'Taxes' },
      ['d3'],
      expect.any(AbortSignal),
    );
    expect(created).toMatchObject({
      result: { summary: 'Made the knowledge base Taxes with 1 document' },
    });
  });
});
