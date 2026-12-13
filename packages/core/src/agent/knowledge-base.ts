import { KNOWLEDGE_BASE_LIMIT } from '@nexus/shared';
import { z } from 'zod';
import {
  clipped,
  counted,
  findByName,
  nameKey,
  requireDocument,
  shownTitle,
  type DocumentRef,
} from './documents';
import { defineTool, ToolError, type Tool } from './tools';

/** One of the user's knowledge bases: a named group of documents, searched together. */
export interface KnowledgeBaseRef {
  readonly id: string;
  readonly name: string;
  readonly documentIds: readonly string[];
}

/** Where documents go: a knowledge base there is, or a new one with this name. */
export type KnowledgeBaseTarget = { readonly id: string } | { readonly create: string };

/** The user's documents and knowledge bases, for the tool that adds one to the other. */
export interface KnowledgeBaseStore {
  /** Every one of the user's documents, whatever this chat's scope. */
  documents(signal: AbortSignal): Promise<readonly DocumentRef[]>;
  knowledgeBases(signal: AbortSignal): Promise<readonly KnowledgeBaseRef[]>;
  /**
   * Adds documents to a knowledge base, making it first if it is new; those in it already
   * stay. Returns the knowledge base as it is now.
   */
  add(
    target: KnowledgeBaseTarget,
    documentIds: readonly string[],
    signal: AbortSignal,
  ): Promise<KnowledgeBaseRef>;
}

/** Documents one call may add. */
const MAX_DOCUMENTS = 10;

const AddArguments = z.strictObject({
  documents: z
    .array(z.string().trim().min(1).max(300))
    .min(1)
    .max(MAX_DOCUMENTS)
    .describe('The titles of the documents to add, or enough of each to tell it apart.'),
  knowledgeBase: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((name) => !/\p{Cc}/u.test(name), 'Remove control characters.')
    .describe("The knowledge base's name."),
  create: z
    .boolean()
    .default(false)
    .describe(
      'true to make a new knowledge base with that name when none has it. Only when the user ' +
        'asked for a new one.',
    ),
});
type AddArgs = z.infer<typeof AddArguments>;

/** What a call would do. */
interface Plan {
  readonly target:
    | { readonly kind: 'existing'; readonly base: KnowledgeBaseRef }
    | { readonly kind: 'new'; readonly name: string };
  /** The documents named that aren't in it yet. */
  readonly adding: readonly DocumentRef[];
  /** The documents named that are in it already. */
  readonly already: readonly DocumentRef[];
}

function baseListing(bases: readonly KnowledgeBaseRef[]): string {
  return bases
    .slice(0, KNOWLEDGE_BASE_LIMIT)
    .map((base) => `- ${shownTitle(base.name)} (${counted(base.documentIds.length, 'document')})`)
    .join('\n');
}

/** The knowledge base a name means, a new one, or a ToolError saying which there are. */
function targetFor(name: string, create: boolean, bases: readonly KnowledgeBaseRef[]) {
  const ambiguous = (candidates: readonly KnowledgeBaseRef[]) =>
    new ToolError(
      'More than one knowledge base fits that name. Call again with the full name of the one ' +
        'you mean; the ones that fit are listed below.',
      { data: { label: 'knowledge_bases', text: baseListing(candidates) } },
    );
  const same = bases.filter((base) => nameKey(base.name) === nameKey(name));
  const [only] = same;
  if (same.length === 1 && only) return { kind: 'existing', base: only } as const;
  if (same.length > 1) throw ambiguous(same);
  if (create) {
    if (bases.length >= KNOWLEDGE_BASE_LIMIT) {
      throw new ToolError(
        `The user has ${String(KNOWLEDGE_BASE_LIMIT)} knowledge bases, the most there may be, ` +
          'so no new one can be made. Tell them they can delete one on the Knowledge page.',
      );
    }
    return { kind: 'new', name: name.replace(/\s+/g, ' ').trim() } as const;
  }
  const match = findByName(name, bases, (base) => base.name);
  if (match.kind === 'found') return { kind: 'existing', base: match.item } as const;
  if (match.kind === 'ambiguous') throw ambiguous(match.items);
  if (bases.length === 0) {
    throw new ToolError(
      'The user has no knowledge bases yet. Call again with create set to true to make one, ' +
        'if the user asked for that.',
    );
  }
  throw new ToolError(
    'No knowledge base has that name. Call again with the name of one of these, as listed ' +
      'below, or with create set to true if the user asked for a new one.',
    { data: { label: 'knowledge_bases', text: baseListing(bases) } },
  );
}

async function planFor(args: AddArgs, store: KnowledgeBaseStore, signal: AbortSignal) {
  const [documents, bases] = await Promise.all([
    store.documents(signal),
    store.knowledgeBases(signal),
  ]);
  if (documents.length === 0) throw new ToolError('The user has no documents to add yet.');
  const named = args.documents.map((name) => requireDocument(name, documents));
  const chosen = [...new Map(named.map((document) => [document.id, document])).values()];
  const target = targetFor(args.knowledgeBase, args.create, bases);
  const inBase = new Set(target.kind === 'existing' ? target.base.documentIds : []);
  const plan: Plan = {
    target,
    adding: chosen.filter((document) => !inBase.has(document.id)),
    already: chosen.filter((document) => inBase.has(document.id)),
  };
  if (plan.adding.length === 0) {
    throw new ToolError(
      `${plan.already.length === 1 ? 'That document is' : 'Those documents are'} in that ` +
        'knowledge base already: there is nothing to add.',
    );
  }
  return plan;
}

/** A title or name for the approval card: one line, in quotes. */
function quoted(text: string): string {
  return `“${clipped(text, 80)}”`;
}

/** “A”, “B” and “C”. */
function quotedList(texts: readonly string[]): string {
  const all = texts.map(quoted);
  return all.length <= 1
    ? (all[0] ?? '')
    : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;
}

/** The exact action, for the user to approve. */
function actionOf(plan: Plan): string {
  const titles = quotedList(plan.adding.map((document) => document.title));
  return plan.target.kind === 'new'
    ? `Create the knowledge base ${quoted(plan.target.name)} and add ${titles} to it`
    : `Add ${titles} to the knowledge base ${quoted(plan.target.base.name)}`;
}

/**
 * The tool that puts documents in a knowledge base, making it if the user asked for a new one,
 * once they approve the exact action.
 */
export function addToKnowledgeBaseTool(store: KnowledgeBaseStore): Tool {
  return defineTool({
    name: 'add_to_knowledge_base',
    version: 1,
    description:
      "Puts some of the user's documents in one of their knowledge bases (named groups of " +
      'documents, searched together), or in a new one when they ask for that. Use it only ' +
      'when the user asks. They see exactly what it will do and approve it first.',
    permission: 'consequential',
    arguments: AddArguments,
    timeoutMs: 10_000,
    maxResultChars: 4_000,
    // Its documents and knowledge bases, then a new one made and the documents added.
    maxRequests: 4,
    describe: async (args, { signal }) => actionOf(await planFor(args, store, signal)),
    run: async (args, { signal }) => {
      const plan = await planFor(args, store, signal);
      const created = plan.target.kind === 'new';
      const base = await store.add(
        plan.target.kind === 'new' ? { create: plan.target.name } : { id: plan.target.base.id },
        plan.adding.map((document) => document.id),
        signal,
      );
      const added = counted(plan.adding.length, 'document');
      return {
        text:
          `Done: ${added} added to ${created ? 'a new' : 'the'} knowledge base, which holds ` +
          `${counted(base.documentIds.length, 'document')} now. Its name and the documents ` +
          'added are below, as data.',
        data: {
          label: 'knowledge_base',
          text: [
            `Knowledge base: ${shownTitle(base.name)}`,
            'Added:',
            ...plan.adding.map((document) => `- ${shownTitle(document.title)}`),
          ].join('\n'),
        },
        summary: created
          ? `Made the knowledge base ${clipped(base.name, 40)} with ${added}`
          : `Added ${added} to ${clipped(base.name, 40)}`,
        output: {
          knowledgeBase: { id: base.id, name: base.name, created },
          added: plan.adding.map((document) => ({ id: document.id, title: document.title })),
          already: plan.already.map((document) => ({ id: document.id, title: document.title })),
        },
      };
    },
  });
}
