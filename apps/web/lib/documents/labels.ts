import {
  DOCUMENT_TYPES,
  documentFailureMessage,
  type DocumentItem,
  type DocumentMimeType,
} from '@nexus/shared';
import type { TimeOptions } from '@/lib/time';

/** What the Knowledge page and the message box say about documents. */

/** Every extension the file picker offers, such as `.pdf,.docx,…`. */
export const ACCEPTED_EXTENSIONS = Object.values(DOCUMENT_TYPES)
  .flatMap((type) => type.extensions)
  .join(',');

/** "PDF", "Word", "Text", "Markdown" or "CSV". */
export function typeLabel(type: DocumentMimeType): string {
  return DOCUMENT_TYPES[type].label;
}

/** "820 bytes", "512 KB", "4.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString()} bytes`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${Math.round(kilobytes).toLocaleString()} KB`;
  const megabytes = kilobytes / 1024;
  return `${megabytes.toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
}

const plural = (count: number, noun: string) =>
  `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

/** "PDF · 12 pages · 40 passages · 1.2 MB". */
export function documentFacts(document: DocumentItem): string {
  return [
    typeLabel(document.mimeType),
    document.pageCount === null ? null : plural(document.pageCount, 'page'),
    plural(document.chunkCount, 'passage'),
    sizeText(document.sizeBytes),
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

export type DocumentState =
  | { readonly tone: 'ready'; readonly label: string }
  | { readonly tone: 'working'; readonly label: string }
  | { readonly tone: 'unfinished' | 'failed'; readonly label: string; readonly detail: string };

/**
 * Where a document stands. One being added on this page is "working"; one left unfinished
 * (adding was stopped or failed) resumes when the same file is added again within a day.
 */
export function documentState(document: DocumentItem, beingAdded: boolean): DocumentState {
  if (document.status === 'ready') return { tone: 'ready', label: 'Ready' };
  if (document.status === 'failed') {
    return { tone: 'failed', label: 'Failed', detail: documentFailureMessage(document.error) };
  }
  if (beingAdded) return { tone: 'working', label: 'Indexing…' };
  return {
    tone: 'unfinished',
    label: 'Unfinished',
    detail:
      'Adding this file stopped partway. Add the same file again within a day to go on from ' +
      'where it stopped.',
  };
}

/** "Added 12 Dec 2026". */
export function addedText(iso: string, options: TimeOptions = {}): string {
  const day = new Intl.DateTimeFormat(options.locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: options.timeZone,
  });
  return `Added ${day.format(new Date(iso))}`;
}

/** "Page 3", "Pages 3–4", or null without pages. */
export function pagesText(pageStart: number | null, pageEnd: number | null): string | null {
  if (pageStart === null) return null;
  if (pageEnd === null || pageEnd === pageStart) return `Page ${pageStart.toLocaleString()}`;
  return `Pages ${pageStart.toLocaleString()}–${pageEnd.toLocaleString()}`;
}

/** How much of each limit the documents use: "3 of 25 documents · 140 of 3,000 passages…". */
export function usageText(
  documents: readonly DocumentItem[],
  limits: { readonly documents: number; readonly chunks: number; readonly storageBytes: number },
): string {
  // A failed document gives its passages and its file space back.
  const kept = documents.filter((document) => document.status !== 'failed');
  const passages = kept.reduce((sum, document) => sum + document.chunkCount, 0);
  const bytes = kept.reduce((sum, document) => sum + document.sizeBytes, 0);
  return [
    `${documents.length.toLocaleString()} of ${plural(limits.documents, 'document')}`,
    `${passages.toLocaleString()} of ${plural(limits.chunks, 'passage')}`,
    `${sizeText(bytes)} of ${sizeText(limits.storageBytes)}`,
  ].join(' · ');
}

export type UploadStatus = 'queued' | 'adding' | 'ready' | 'paused' | 'failed' | 'cancelled';

/** The status line under the files being added: how many are left, or how they went. */
export function uploadsText(uploads: readonly { readonly status: UploadStatus }[]): string {
  const count = (status: UploadStatus) =>
    uploads.filter((upload) => upload.status === status).length;
  const busy = count('queued') + count('adding');
  if (busy > 0) return `Adding ${plural(busy, 'file')}…`;
  const outcomes: [number, string][] = [
    [count('ready'), 'ready'],
    [count('paused'), 'paused'],
    [count('failed'), 'couldn’t be added'],
    [count('cancelled'), 'cancelled'],
  ];
  const parts = outcomes
    .filter(([number]) => number > 0)
    .map(([number, outcome]) => `${number.toLocaleString()} ${outcome}`);
  return parts.length === 0 ? '' : `Finished adding files: ${parts.join(', ')}.`;
}
