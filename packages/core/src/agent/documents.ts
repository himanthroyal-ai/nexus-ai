import { DOCUMENT_TYPES, type DocumentMimeType } from '@nexus/shared';
import { LEFT_OUT, type RankedPassage, type RetrievalOutcome } from '../rag/retrieval';
import { injectionSignals } from '../security';
import { ToolError } from './tools';

/** One of the user's documents, as the document tools name and find it. */
export interface DocumentRef {
  readonly id: string;
  readonly title: string;
  readonly mimeType: string;
}

/** What a name finds among things with names: one, several equally good, or none. */
export type NameMatch<T> =
  | { readonly kind: 'found'; readonly item: T }
  | { readonly kind: 'ambiguous'; readonly items: readonly T[] }
  | { readonly kind: 'none' };

export type DocumentMatch =
  | { readonly kind: 'found'; readonly document: DocumentRef }
  | { readonly kind: 'ambiguous'; readonly documents: readonly DocumentRef[] }
  | { readonly kind: 'none' };

/** A name as it is compared: lower case, without a file's extension, punctuation as spaces. */
export function nameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.(pdf|docx?|txt|md|markdown|csv|tsv)$/u, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The thing a name means: the one whose name it is (case and extension aside), else the one
 * whose name holds it, else the one sharing most of its words. Several equally good ones are
 * ambiguous; nothing close is none.
 */
export function findByName<T>(
  name: string,
  items: readonly T[],
  nameOf: (item: T) => string,
): NameMatch<T> {
  const wanted = nameKey(name);
  if (wanted === '') return { kind: 'none' };
  const pick = (candidates: readonly T[]): NameMatch<T> | undefined =>
    candidates.length === 1 && candidates[0] !== undefined
      ? { kind: 'found', item: candidates[0] }
      : candidates.length > 1
        ? { kind: 'ambiguous', items: candidates }
        : undefined;

  const keyed = items.map((item) => ({ item, key: nameKey(nameOf(item)) }));
  const exact = pick(keyed.filter((one) => one.key === wanted).map((one) => one.item));
  if (exact) return exact;
  const holding = pick(
    keyed.filter((one) => one.key !== '' && one.key.includes(wanted)).map((one) => one.item),
  );
  if (holding) return holding;

  const words = [...new Set(wanted.split(' ').filter((word) => word.length > 1))];
  if (words.length === 0) return { kind: 'none' };
  const scored = keyed.map((one) => {
    const own = new Set(one.key.split(' '));
    return { item: one.item, share: words.filter((word) => own.has(word)).length / words.length };
  });
  const best = Math.max(0, ...scored.map((one) => one.share));
  if (best < 0.5) return { kind: 'none' };
  return (
    pick(scored.filter((one) => one.share === best).map((one) => one.item)) ?? { kind: 'none' }
  );
}

/** The document a name means (`findByName`, by title). */
export function findDocument(name: string, documents: readonly DocumentRef[]): DocumentMatch {
  const match = findByName(name, documents, (document) => document.title);
  if (match.kind === 'found') return { kind: 'found', document: match.item };
  if (match.kind === 'ambiguous') return { kind: 'ambiguous', documents: match.items };
  return match;
}

/** A title as a tool shows it: one line, and left out if it reads like instructions to an AI. */
export function shownTitle(title: string): string {
  const line = title.replace(/\s+/g, ' ').trim().slice(0, 200);
  return injectionSignals(line).length > 0 ? LEFT_OUT : line;
}

function typeLabel(mimeType: string): string {
  return mimeType in DOCUMENT_TYPES ? DOCUMENT_TYPES[mimeType as DocumentMimeType].label : 'file';
}

/** The documents as a list for the model: their titles are data, so it goes fenced. */
export function documentListing(documents: readonly DocumentRef[]): string {
  return documents
    .slice(0, 50)
    .map((document) => `- ${shownTitle(document.title)} (${typeLabel(document.mimeType)})`)
    .join('\n');
}

/**
 * The document a name means, or a ToolError that lists the ones there are (fenced, as data), so
 * the model can call again with a title that is there. `what` names the kind: "CSV file".
 */
export function requireDocument(
  name: string,
  documents: readonly DocumentRef[],
  what = 'document',
): DocumentRef {
  if (documents.length === 0) {
    throw new ToolError(
      `There is no ${what} to use: the user has none ready in this chat's scope.`,
    );
  }
  const match = findDocument(name, documents);
  if (match.kind === 'found') return match.document;
  if (match.kind === 'ambiguous') {
    throw new ToolError(
      `More than one ${what} fits that name. Call again with the full title of the one you ` +
        'mean; the ones that fit are listed below.',
      { data: { label: 'documents', text: documentListing(match.documents) } },
    );
  }
  throw new ToolError(
    `No ${what} has that title. Call again with the title of one of these, as listed below.`,
    { data: { label: 'documents', text: documentListing(documents) } },
  );
}

// ── Passages the model is shown, numbered for citing ────────────────────────────────────────

/**
 * The passages a run has shown the model, numbered for citing across all its steps: a passage
 * keeps its number however often it comes back, and the answer's [n] marks are checked against
 * these (ARCHITECTURE §9). The nth is cited as [n].
 */
export interface PassageNumbers {
  /** The passage's number: the one it has, or the next one, which it then keeps. */
  numberOf(passage: RankedPassage): number;
  /** The number the passage has or would get, without giving it one. */
  peek(passage: RankedPassage): number;
  /**
   * The chunk ids numbered, in order: passage n's is the nth. One deleted since a request
   * numbered it keeps its number, so the numbers never shift.
   */
  readonly ids: readonly string[];
  /** The passages numbered that still exist, in order. */
  numbered(): readonly NumberedPassage[];
}

/** A passage, and its number in the run. */
export interface NumberedPassage {
  readonly n: number;
  readonly passage: RankedPassage;
}

/**
 * Numbers for a run's passages. `first`: those its first prompt held, numbered from 1. For a
 * run carried on, `ids` are the chunk ids it numbered, in order, and `first` the passages among
 * them that still exist: a deleted one leaves a gap.
 */
export function passageNumbers(
  first: readonly RankedPassage[] = [],
  ids: readonly string[] = [],
): PassageNumbers {
  const order = [...ids];
  const numbers = new Map(order.map((id, index) => [id, index + 1]));
  const shown = new Map<number, RankedPassage>();
  const peek = (passage: RankedPassage) => numbers.get(passage.chunkId) ?? order.length + 1;
  const numberOf = (passage: RankedPassage) => {
    let n = numbers.get(passage.chunkId);
    if (n === undefined) {
      order.push(passage.chunkId);
      n = order.length;
      numbers.set(passage.chunkId, n);
    }
    shown.set(n, passage);
    return n;
  };
  for (const passage of first) numberOf(passage);
  return {
    numberOf,
    peek,
    ids: order,
    numbered: () => [...shown].sort(([a], [b]) => a - b).map(([n, passage]) => ({ n, passage })),
  };
}

// ── Where the document tools read ───────────────────────────────────────────────────────────

/** What searching the documents found: the relevant passages, best first. */
export interface PassageSearch {
  readonly outcome: RetrievalOutcome;
  readonly passages: readonly RankedPassage[];
  /** The query couldn't be embedded, so only its words were searched for. */
  readonly wordsOnly?: boolean;
}

/** A document's passages in order, as many as were read, and how many it has. */
export interface DocumentRead {
  readonly passages: readonly RankedPassage[];
  readonly total: number;
}

/** The user's documents in this turn's scope (only theirs, by Row Level Security). */
export interface DocumentLibrary {
  /** The documents ready in this turn's scope. */
  list(signal: AbortSignal): Promise<readonly DocumentRef[]>;
  /**
   * The passages about a query, best first: searched for by words and meaning, reranked, and
   * kept when relevant (`rankPassages`). From the documents given, or every one in scope. A
   * search that fails comes back as `unavailable`.
   */
  search(
    query: string,
    documentIds: readonly string[] | undefined,
    signal: AbortSignal,
  ): Promise<PassageSearch>;
  /** A document's passages in order: the first `max`. */
  read(document: DocumentRef, max: number, signal: AbortSignal): Promise<DocumentRead>;
}

/** "1 passage", "3 passages". */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** Text cut to `max` characters, with an ellipsis: for a title in a one-line summary. */
export function clipped(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
