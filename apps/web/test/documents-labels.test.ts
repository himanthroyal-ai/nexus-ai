import { documentFailureMessage, type DocumentItem } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  ACCEPTED_EXTENSIONS,
  addedText,
  documentFacts,
  documentState,
  pagesText,
  sizeText,
  uploadsText,
  usageText,
  type UploadStatus,
} from '@/lib/documents/labels';

const doc = (fields: Partial<DocumentItem> = {}): DocumentItem => ({
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Handbook',
  filename: 'handbook.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 4_096,
  status: 'ready',
  error: null,
  pageCount: 3,
  chunkCount: 3,
  tokenCount: 900,
  language: 'en',
  flaggedChunks: 0,
  createdAt: '2026-12-13T04:00:00.000Z',
  updatedAt: '2026-12-13T04:00:00.000Z',
  ...fields,
});

const uploads = (...statuses: UploadStatus[]) => statuses.map((status) => ({ status }));

describe('document labels', () => {
  it('offers every file type the reader takes', () => {
    expect(ACCEPTED_EXTENSIONS.split(',')).toEqual(
      expect.arrayContaining(['.pdf', '.docx', '.txt', '.md', '.csv']),
    );
  });

  it('gives sizes in bytes, KB and MB', () => {
    expect(sizeText(820)).toBe('820 bytes');
    expect(sizeText(4_096)).toBe('4 KB');
    expect(sizeText(4_404_019)).toBe('4.2 MB');
  });

  it('sums a document up in one line, with pages only for those that have them', () => {
    expect(documentFacts(doc())).toBe('PDF · 3 pages · 3 passages · 4 KB');
    expect(
      documentFacts(
        doc({ mimeType: 'text/plain', pageCount: null, chunkCount: 1, sizeBytes: 747 }),
      ),
    ).toBe('Text · 1 passage · 747 bytes');
  });

  it('says when a document was added, in the time zone asked for', () => {
    expect(addedText('2026-12-12T20:00:00.000Z', { locale: 'en-GB', timeZone: 'UTC' })).toBe(
      'Added 12 Dec 2026',
    );
    expect(
      addedText('2026-12-12T20:00:00.000Z', { locale: 'en-GB', timeZone: 'Asia/Kolkata' }),
    ).toBe('Added 13 Dec 2026');
  });

  it('names one page or a range of pages', () => {
    expect(pagesText(null, null)).toBeNull();
    expect(pagesText(3, null)).toBe('Page 3');
    expect(pagesText(3, 3)).toBe('Page 3');
    expect(pagesText(3, 4)).toBe('Pages 3–4');
  });

  it('tells a ready, an indexing, an unfinished and a failed document apart', () => {
    expect(documentState(doc(), false)).toEqual({ tone: 'ready', label: 'Ready' });
    expect(documentState(doc({ status: 'embedding' }), true)).toEqual({
      tone: 'working',
      label: 'Indexing…',
    });
    const unfinished = documentState(doc({ status: 'embedding' }), false);
    expect(unfinished.tone).toBe('unfinished');
    expect('detail' in unfinished ? unfinished.detail : '').toMatch(/same file again/);
    expect(documentState(doc({ status: 'failed', error: 'no_text' }), false)).toEqual({
      tone: 'failed',
      label: 'Failed',
      detail: documentFailureMessage('no_text'),
    });
  });

  it('counts what the documents use against the limits, leaving failed ones out', () => {
    const limits = { documents: 25, chunks: 3_000, storageBytes: 50 * 1024 * 1024 };
    expect(
      usageText(
        [
          doc(),
          doc({ chunkCount: 2, sizeBytes: 1_024 }),
          doc({ status: 'failed', chunkCount: 40, sizeBytes: 9_000_000 }),
        ],
        limits,
      ),
    ).toBe('3 of 25 documents · 5 of 3,000 passages · 5 KB of 50 MB');
  });

  it('follows the files being added, then says how they went', () => {
    expect(uploadsText([])).toBe('');
    expect(uploadsText(uploads('adding'))).toBe('Adding 1 file…');
    expect(uploadsText(uploads('ready', 'adding', 'queued'))).toBe('Adding 2 files…');
    expect(uploadsText(uploads('ready', 'ready', 'failed'))).toBe(
      'Finished adding files: 2 ready, 1 couldn’t be added.',
    );
    expect(uploadsText(uploads('paused', 'cancelled'))).toBe(
      'Finished adding files: 1 paused, 1 cancelled.',
    );
  });
});
