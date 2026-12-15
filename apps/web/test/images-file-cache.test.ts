// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ attachmentFileUrl: vi.fn() }));
vi.mock('@/lib/images/api', () => api);

/** Cache Storage, as much of it as the picture cache uses, kept in memory. */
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
    });
  }

  keys() {
    return Promise.resolve([...this.stores.keys()]);
  }

  delete(name: string) {
    return Promise.resolve(this.stores.delete(name));
  }
}

const PICTURE = '00000000-0000-4000-8000-000000000001';
const SIGNED = 'https://abc.supabase.co/storage/v1/object/sign/images/p.png?token=t';
const PNG = new Uint8Array([137, 80, 78, 71]);
let memory: MemoryCaches;
let fetchFile: ReturnType<typeof vi.fn>;
let made: Blob[];
let revoked: string[];

/** The cache module as a tab loads it: this tab's object URLs start empty, the browser's don't. */
const newTab = async () => {
  vi.resetModules();
  return import('@/lib/images/file-cache');
};

beforeEach(() => {
  memory = new MemoryCaches();
  vi.stubGlobal('caches', memory);
  fetchFile = vi.fn(() =>
    Promise.resolve(new Response(PNG, { headers: { 'content-type': 'image/png' } })),
  );
  vi.stubGlobal('fetch', fetchFile);
  api.attachmentFileUrl.mockResolvedValue(SIGNED);
  made = [];
  revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    made.push(blob as Blob);
    return `blob:picture-${String(made.length)}`;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revoked.push(url);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

/** Lets the cache's unawaited writes settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('picture cache', () => {
  it('downloads a picture once through a signed link, then shows it from this tab', async () => {
    const { pictureUrl } = await newTab();
    const first = await pictureUrl('user-1', PICTURE);
    expect(first).toBe('blob:picture-1');
    expect(await pictureUrl('user-1', PICTURE)).toBe(first);
    expect(api.attachmentFileUrl).toHaveBeenCalledTimes(1);
    expect(api.attachmentFileUrl).toHaveBeenCalledWith(PICTURE);
    expect(fetchFile).toHaveBeenCalledWith(SIGNED);
    expect(made).toHaveLength(1);
  });

  it('shows a picture again in a new tab from the browser’s copy, downloading nothing', async () => {
    await (await newTab()).pictureUrl('user-1', PICTURE);
    expect([...memory.stores.keys()]).toEqual(['nexus-image-files:user-1']);

    const { pictureUrl } = await newTab();
    await pictureUrl('user-1', PICTURE);
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(api.attachmentFileUrl).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(await made[1]!.arrayBuffer())).toEqual(PNG);
  });

  it('shows a picture just uploaded from the file at hand, and keeps it for later tabs', async () => {
    const file = new Blob([PNG], { type: 'image/png' });
    const { rememberPicture, pictureUrl } = await newTab();
    rememberPicture('user-1', PICTURE, file);
    expect(await pictureUrl('user-1', PICTURE)).toBe('blob:picture-1');
    expect(made[0]).toBe(file);
    await settle();

    await (await newTab()).pictureUrl('user-1', PICTURE);
    expect(fetchFile).not.toHaveBeenCalled();
    expect(api.attachmentFileUrl).not.toHaveBeenCalled();
  });

  it('keeps each person’s pictures apart', async () => {
    const { pictureUrl } = await newTab();
    await pictureUrl('user-1', PICTURE);
    await pictureUrl('user-2', PICTURE);
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect([...memory.stores.keys()]).toEqual([
      'nexus-image-files:user-1',
      'nexus-image-files:user-2',
    ]);
  });

  it('forgets everyone else’s pictures, and all of them on sign-out', async () => {
    const { pictureUrl, forgetPictureFiles } = await newTab();
    const mine = await pictureUrl('user-1', PICTURE);
    const theirs = await pictureUrl('user-2', PICTURE);
    memory.stores.set('another-app', new Map());

    await forgetPictureFiles('user-1');
    await settle();
    expect([...memory.stores.keys()]).toEqual(['nexus-image-files:user-1', 'another-app']);
    expect(revoked).toEqual([theirs]);
    // Theirs would be downloaded again; mine is still at hand.
    expect(await pictureUrl('user-1', PICTURE)).toBe(mine);

    await forgetPictureFiles();
    await settle();
    expect([...memory.stores.keys()]).toEqual(['another-app']);
    expect(revoked).toEqual([theirs, mine]);
  });

  it('says when the download fails, keeps nothing, and tries again next time', async () => {
    fetchFile.mockResolvedValueOnce(new Response('Gone', { status: 404 }));
    const { pictureUrl } = await newTab();
    await expect(pictureUrl('user-1', PICTURE)).rejects.toThrow(
      /picture couldn’t be downloaded \(404\)/,
    );
    expect(memory.stores.get('nexus-image-files:user-1')?.size).toBe(0);

    expect(await pictureUrl('user-1', PICTURE)).toBe('blob:picture-1');
    expect(fetchFile).toHaveBeenCalledTimes(2);
  });

  it('downloads in each new tab where the browser keeps no caches', async () => {
    vi.stubGlobal('caches', undefined);
    await (await newTab()).pictureUrl('user-1', PICTURE);
    const { pictureUrl, forgetPictureFiles } = await newTab();
    await pictureUrl('user-1', PICTURE);
    expect(fetchFile).toHaveBeenCalledTimes(2);
    await expect(forgetPictureFiles()).resolves.toBeUndefined();
  });
});
