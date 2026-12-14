import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DocumentMimeType } from '@nexus/shared';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParseRequest, ParseResponse } from '@/lib/documents/parse';

// The worker's script, run here with stand-ins for its `onmessage` and `postMessage`.
const CORPUS = path.resolve(import.meta.dirname, '../../../packages/eval/datasets/documents');

interface Scope {
  onmessage: ((event: { data: ParseRequest }) => void) | null;
}

let posted: ParseResponse[];

function send(type: DocumentMimeType, bytes: ArrayBuffer) {
  (globalThis as unknown as Scope).onmessage?.({
    data: { type, bytes, cMapUrl: 'http://localhost:3100/pdfjs/cmaps/' },
  });
}

async function answer(): Promise<ParseResponse | undefined> {
  await vi.waitFor(() => {
    expect(posted.some((message) => message.kind !== 'progress')).toBe(true);
  });
  return posted.at(-1);
}

// Loading the worker's modules the first time (pdf.js among them) takes seconds on a busy
// computer: more than a hook's usual 10.
beforeAll(async () => {
  await import('@/lib/documents/parse.worker');
}, 60_000);

beforeEach(() => {
  posted = [];
  vi.stubGlobal('postMessage', (message: ParseResponse) => {
    posted.push(message);
  });
});

describe('the document worker', () => {
  it('answers with the document, after its progress', async () => {
    send('text/plain', new Uint8Array(readFileSync(path.join(CORPUS, 'meeting-notes.txt'))).buffer);
    const last = await answer();
    expect(posted[0]).toEqual({ kind: 'progress', done: 1, total: 1 });
    expect(last).toMatchObject({ kind: 'done', document: { parser: 'text', language: 'en' } });
  });

  it('answers with the reason a file is refused', async () => {
    send('application/pdf', Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]).buffer);
    expect(await answer()).toEqual({ kind: 'problem', problem: 'executable' });
  });

  it('answers that it failed when something other than the file went wrong', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // No parser handles this type, so reading breaks inside the reader, not on the file.
    send('application/zip' as DocumentMimeType, new TextEncoder().encode('text').buffer);
    expect(await answer()).toEqual({ kind: 'failed' });
    expect(logged).toHaveBeenCalledWith('The document reader failed:', expect.any(TypeError));
  });
});
