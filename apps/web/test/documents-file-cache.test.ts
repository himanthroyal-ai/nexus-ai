// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentFile, forgetDocumentFile, forgetDocumentFiles } from '@/lib/documents/file-cache';

const api = vi.hoisted(() => ({ documentFileUrl: vi.fn() }));
vi.mock('@/lib/documents/api', () => api);

/** Cache Storage, as much of it as the file cache uses, kept in memory. */
class MemoryCaches {
  readonly stores = new Map<string, Map<string, Response>>();

  open(name: string) {
    const store = this.stores.get(name) ?? new Map<string, Response>();
    this.stores.set(name, store);
    return Promise.resolve({
      match: (key: string) => Promise.resolve(store.get(key)?.clone()),
      put: (key: string, response: Response) => {
        store.set(key, response);
        return Promise.resolve();
      },
      delete: (key: string) => Promise.resolve(store.delete(key)),
    });
  }

  keys() {
    return Promise.resolve([...this.stores.keys()]);
  }

  delete(name: string) {
    return Promise.resolve(this.stores.delete(name));
  }
}

const DOC = '00000000-0000-4000-8000-000000000001';
const SIGNED = 'https://abc.supabase.co/storage/v1/object/sign/documents/file.pdf?token=t';
let memory: MemoryCaches;
let fetchFile: ReturnType<typeof vi.fn>;

beforeEach(() => {
  memory = new MemoryCaches();
  vi.stubGlobal('caches', memory);
  fetchFile = vi.fn(() => Promise.resolve(new Response(new Uint8Array([37, 80, 68, 70]))));
  vi.stubGlobal('fetch', fetchFile);
  api.documentFileUrl.mockResolvedValue(SIGNED);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const text = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

describe('document file cache', () => {
  it('downloads a file once through a signed link, then keeps it', async () => {
    expect(text(await documentFile('user-1', DOC))).toBe('%PDF');
    expect(text(await documentFile('user-1', DOC))).toBe('%PDF');
    expect(api.documentFileUrl).toHaveBeenCalledTimes(1);
    expect(fetchFile).toHaveBeenCalledWith(SIGNED, {});
    expect([...memory.stores.keys()]).toEqual(['nexus-document-files:user-1']);
  });

  it('keeps each person’s files apart', async () => {
    await documentFile('user-1', DOC);
    await documentFile('user-2', DOC);
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  it('forgets everyone else’s files, and all of them on sign-out', async () => {
    await documentFile('user-1', DOC);
    await documentFile('user-2', DOC);
    memory.stores.set('another-app', new Map());

    await forgetDocumentFiles('user-2');
    expect([...memory.stores.keys()]).toEqual(['nexus-document-files:user-2', 'another-app']);
    await forgetDocumentFiles();
    expect([...memory.stores.keys()]).toEqual(['another-app']);
  });

  it('forgets a deleted document’s file', async () => {
    await documentFile('user-1', DOC);
    await forgetDocumentFile(DOC);
    await documentFile('user-1', DOC);
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  it('says when the download fails, and keeps nothing', async () => {
    fetchFile.mockResolvedValueOnce(new Response('Gone', { status: 404 }));
    await expect(documentFile('user-1', DOC)).rejects.toThrow(/couldn’t be downloaded \(404\)/);
    expect(memory.stores.get('nexus-document-files:user-1')?.size).toBe(0);
  });

  it('downloads every time where the browser keeps no caches', async () => {
    vi.stubGlobal('caches', undefined);
    await documentFile('user-1', DOC);
    await documentFile('user-1', DOC);
    expect(fetchFile).toHaveBeenCalledTimes(2);
    await expect(forgetDocumentFiles()).resolves.toBeUndefined();
  });
});
