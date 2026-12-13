import type { DocumentItem, DocumentScope, KnowledgeBase } from '@nexus/shared';

/**
 * What Docs in the message box answers from: every document, or the documents and knowledge
 * bases ticked in its menu. Null: Docs is off.
 */
export type DocsChoice =
  | { readonly scope: 'all' }
  | {
      readonly scope: 'chosen';
      readonly documentIds: readonly string[];
      readonly knowledgeBaseIds: readonly string[];
    };

type ChosenKind = 'documentIds' | 'knowledgeBaseIds';

const NOTHING_CHOSEN = { scope: 'chosen', documentIds: [], knowledgeBaseIds: [] } as const;

/**
 * Ticks or unticks one source. Ticking one while Docs is off, or on for every document,
 * narrows it to that one; unticking the last turns Docs off.
 */
function withChosen(
  choice: DocsChoice | null,
  kind: ChosenKind,
  id: string,
  inside: boolean,
): DocsChoice | null {
  const chosen = choice?.scope === 'chosen' ? choice : NOTHING_CHOSEN;
  const others = chosen[kind].filter((item) => item !== id);
  const next = { ...chosen, [kind]: inside ? [...others, id] : others };
  return next.documentIds.length + next.knowledgeBaseIds.length === 0 ? null : next;
}

export function withDocument(
  choice: DocsChoice | null,
  documentId: string,
  inside: boolean,
): DocsChoice | null {
  return withChosen(choice, 'documentIds', documentId, inside);
}

export function withKnowledgeBase(
  choice: DocsChoice | null,
  knowledgeBaseId: string,
  inside: boolean,
): DocsChoice | null {
  return withChosen(choice, 'knowledgeBaseIds', knowledgeBaseId, inside);
}

/** A file attached in the message box, once ready: answered from with what is chosen. */
export function withAttached(choice: DocsChoice | null, documentId: string): DocsChoice {
  if (choice?.scope === 'all') return choice;
  const chosen = choice ?? NOTHING_CHOSEN;
  const others = chosen.documentIds.filter((id) => id !== documentId);
  return { ...chosen, documentIds: [...others, documentId] };
}

/** Leaves out what was deleted meanwhile; nothing left turns Docs off. */
export function pruneChoice(
  choice: DocsChoice | null,
  documents: readonly DocumentItem[],
  knowledgeBases: readonly KnowledgeBase[],
): DocsChoice | null {
  if (choice?.scope !== 'chosen') return choice;
  const documentIds = choice.documentIds.filter((id) =>
    documents.some((document) => document.id === id),
  );
  const knowledgeBaseIds = choice.knowledgeBaseIds.filter((id) =>
    knowledgeBases.some((base) => base.id === id),
  );
  if (documentIds.length + knowledgeBaseIds.length === 0) return null;
  const unchanged =
    documentIds.length === choice.documentIds.length &&
    knowledgeBaseIds.length === choice.knowledgeBaseIds.length;
  return unchanged ? choice : { scope: 'chosen', documentIds, knowledgeBaseIds };
}

/** The `documents` of a message or a regenerate request; absent when Docs is off. */
export function requestScope(choice: DocsChoice | null): DocumentScope | undefined {
  if (choice === null) return undefined;
  if (choice.scope === 'all') return { scope: 'all' };
  return {
    scope: 'chosen',
    documentIds: [...choice.documentIds],
    knowledgeBaseIds: [...choice.knowledgeBaseIds],
  };
}

/** The Docs button's name: "Docs: off", "Docs: all documents", "Docs: 2 chosen". */
export function docsLabel(choice: DocsChoice | null): string {
  if (choice === null) return 'Docs: off';
  if (choice.scope === 'all') return 'Docs: all documents';
  const count = choice.documentIds.length + choice.knowledgeBaseIds.length;
  return `Docs: ${count.toLocaleString()} chosen`;
}
