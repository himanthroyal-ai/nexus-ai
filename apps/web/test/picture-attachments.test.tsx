// @vitest-environment happy-dom
import { IMAGE_PROBLEMS, type MessageImage } from '@nexus/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer } from '@/components/chat/composer';
import {
  MessagePictures,
  PictureChips,
  usePictureAttachments,
  type PicturesState,
} from '@/components/chat/picture-attachments';
import { ApiError } from '@/lib/api';
import type { AttachDependencies } from '@/lib/images/attach';

const files = vi.hoisted(() => ({
  pictureUrl: vi.fn<(user: string, id: string) => Promise<string>>(),
}));
vi.mock('@/lib/images/file-cache', () => files);

const id = (n: number) => `00000000-0000-4000-8000-0000000000a${String(n)}`;
const image = (n: number, fields: Partial<MessageImage> = {}): MessageImage => ({
  id: id(n),
  mimeType: 'image/jpeg',
  width: 640,
  height: 480,
  ...fields,
});
const file = (name: string) => new File([new Uint8Array(10)], name, { type: 'image/png' });

/** Fakes for each step: each picture is started with the next id, in order. */
function fakeDeps() {
  let started = 0;
  const blob = new Blob([new Uint8Array(20)], { type: 'image/jpeg' });
  return {
    prepare: vi.fn<AttachDependencies['prepare']>(() =>
      Promise.resolve({ blob, mimeType: 'image/jpeg', width: 640, height: 480 }),
    ),
    start: vi.fn<AttachDependencies['start']>(() => {
      started += 1;
      return Promise.resolve({
        id: id(started),
        upload: { url: 'https://storage.test/u', contentType: 'image/jpeg' },
      });
    }),
    upload: vi.fn<AttachDependencies['upload']>(() => Promise.resolve()),
    complete: vi.fn<AttachDependencies['complete']>((attachmentId) =>
      Promise.resolve(image(Number(attachmentId.slice(-1)))),
    ),
    remove: vi.fn<AttachDependencies['remove']>(() => Promise.resolve()),
    discard: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
  };
}

let state: PicturesState | null = null;
const keep = (pictures: PicturesState) => {
  state = pictures;
};
function Harness({ deps }: { readonly deps: ReturnType<typeof fakeDeps> }) {
  const pictures = usePictureAttachments(deps);
  useEffect(() => {
    keep(pictures);
  });
  return <PictureChips pictures={pictures} />;
}
const current = () => {
  if (!state) throw new Error('not rendered');
  return state;
};

const revoke = vi.fn<(url: string) => void>();
beforeEach(() => {
  let made = 0;
  URL.createObjectURL = vi.fn(() => {
    made += 1;
    return `blob:preview-${String(made)}`;
  });
  revoke.mockReset();
  URL.revokeObjectURL = revoke;
});
afterEach(() => {
  cleanup();
  state = null;
  files.pictureUrl.mockReset();
});

describe('pictures in the message box', () => {
  it('attaches up to four, showing each, and says why a fifth isn’t', async () => {
    const deps = fakeDeps();
    render(<Harness deps={deps} />);
    act(() => {
      current().attach(['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map(file));
    });
    expect(current().adding).toBe(true);
    await waitFor(() => {
      expect(current().ready).toBe(4);
    });
    expect(current().adding).toBe(false);
    const list = screen.getByRole('list', { name: 'Pictures to send' });
    expect(
      within(list)
        .getAllByRole('img')
        .map((img) => img.getAttribute('alt') ?? img.getAttribute('aria-label')),
    ).toEqual(['a.png', 'b.png', 'c.png', 'd.png', 'e.png']);
    expect(screen.getByRole('alert').textContent).toContain(`e.png: ${IMAGE_PROBLEMS.too_many}`);
    expect(deps.start).toHaveBeenCalledTimes(4);

    // Two picks in one moment both count: there is no room left.
    act(() => {
      current().attach([file('f.png')]);
    });
    expect(deps.start).toHaveBeenCalledTimes(4);
  });

  it('shows the server’s reason for a picture it refused', async () => {
    const deps = fakeDeps();
    deps.start.mockRejectedValueOnce(
      new ApiError(429, null, 'You can attach 40 pictures a day. Try again tomorrow.'),
    );
    render(<Harness deps={deps} />);
    act(() => {
      current().attach([file('late.png')]);
    });
    expect((await screen.findByRole('alert')).textContent).toContain(
      'late.png: You can attach 40 pictures a day. Try again tomorrow.',
    );
    expect(current().ready).toBe(0);
    // The alert can show a moment before adding ends.
    await waitFor(() => {
      expect(current().adding).toBe(false);
    });
  });

  it('deletes a picture taken away, and stops one still being attached', async () => {
    const deps = fakeDeps();
    let finishUpload: () => void = () => undefined;
    render(<Harness deps={deps} />);
    act(() => {
      current().attach([file('a.png')]);
    });
    await waitFor(() => {
      expect(current().ready).toBe(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.png' }));
    expect(deps.discard).toHaveBeenCalledWith(id(1));
    expect(screen.queryByRole('list')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:preview-1');

    deps.upload.mockImplementationOnce(
      (_url, _file, _type, options) =>
        new Promise((resolve, reject) => {
          finishUpload = () => {
            resolve();
          };
          options.signal.addEventListener('abort', () => {
            reject(new DOMException('stopped', 'AbortError'));
          });
        }),
    );
    act(() => {
      current().attach([file('b.png')]);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Stop attaching b.png' }));
    await waitFor(() => {
      expect(deps.remove).toHaveBeenCalledWith(id(2));
    });
    finishUpload();
    expect(current().items).toEqual([]);
  });

  it('hands ready pictures to a message, and puts back a refused one’s', async () => {
    const deps = fakeDeps();
    render(<Harness deps={deps} />);
    act(() => {
      current().attach([file('a.png'), file('b.png')]);
    });
    await waitFor(() => {
      expect(current().ready).toBe(2);
    });
    let taken: ReturnType<PicturesState['take']> = [];
    act(() => {
      taken = current().take();
    });
    expect(taken.map((picture) => picture.image.id)).toEqual([id(1), id(2)]);
    expect(current().items).toEqual([]);

    act(() => {
      current().restore(taken);
    });
    expect(current().items.map((item) => [item.status, item.image?.id])).toEqual([
      ['ready', id(1)],
      ['ready', id(2)],
    ]);
    // Not over pictures attached meanwhile.
    act(() => {
      current().restore([taken[0] ?? taken[1]].filter((picture) => picture !== undefined));
    });
    expect(current().items).toHaveLength(2);
    expect(deps.discard).not.toHaveBeenCalled();
  });

  it('deletes pictures never sent when the screen closes', async () => {
    const deps = fakeDeps();
    const { unmount } = render(<Harness deps={deps} />);
    act(() => {
      current().attach([file('a.png')]);
    });
    await waitFor(() => {
      expect(current().ready).toBe(1);
    });
    unmount();
    expect(deps.discard).toHaveBeenCalledWith(id(1));
  });
});

describe('pictures in a sent message', () => {
  it('shows each in its order, and opens one at full size', async () => {
    files.pictureUrl.mockImplementation((_user, imageId) => Promise.resolve(`blob:${imageId}`));
    render(
      <MessagePictures images={[image(1), image(2, { width: 300, height: 7 })]} userId="u1" />,
    );
    const list = screen.getByRole('list', { name: 'Pictures sent' });
    const shown = await within(list).findAllByRole('img');
    expect(shown.map((img) => [img.getAttribute('alt'), img.getAttribute('src')])).toEqual([
      ['Picture 1 of 2', `blob:${id(1)}`],
      ['Picture 2 of 2', `blob:${id(2)}`],
    ]);
    expect(files.pictureUrl).toHaveBeenCalledWith('u1', id(1));

    fireEvent.click(screen.getByRole('button', { name: 'Open picture 2 of 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Picture 2 of 2' });
    expect(within(dialog).getByRole('img', { name: 'Picture 2 of 2' }).getAttribute('width')).toBe(
      '300',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close the picture' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('says when a picture can’t be loaded', async () => {
    files.pictureUrl.mockRejectedValue(new Error('gone'));
    render(<MessagePictures images={[image(1)]} userId="u1" />);
    expect(
      await screen.findByRole('img', { name: 'Picture you sent (couldn’t be loaded)' }),
    ).toBeTruthy();
  });

  it('shows nothing for a message without pictures', () => {
    const { container } = render(<MessagePictures images={[]} userId="u1" />);
    expect(container.innerHTML).toBe('');
  });
});

function ComposerHarness({ onFiles }: { readonly onFiles: (files: readonly File[]) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <Composer
      value=""
      onChange={() => undefined}
      onSend={() => undefined}
      onStop={() => undefined}
      busy={false}
      stopping={false}
      textareaRef={ref}
      placeholder="Ask about the picture"
      onFiles={onFiles}
    />
  );
}

describe('the composer and files', () => {
  it('attaches a pasted or dropped picture, but pastes text as text', () => {
    const onFiles = vi.fn();
    render(<ComposerHarness onFiles={onFiles} />);
    const box = screen.getByRole('textbox', { name: 'Message NEXUS' });
    expect(box.getAttribute('placeholder')).toBe('Ask about the picture');
    const picture = file('pasted.png');

    fireEvent.paste(box, { clipboardData: { files: [picture], getData: () => '' } });
    expect(onFiles).toHaveBeenCalledWith([picture]);

    // An office app copies a picture of the text it copies: the text is what is meant.
    fireEvent.paste(box, { clipboardData: { files: [picture], getData: () => 'some words' } });
    expect(onFiles).toHaveBeenCalledTimes(1);

    // The bordered box around where the message is written.
    const dropZone = box.parentElement;
    if (!dropZone) throw new Error('no message box');
    fireEvent.drop(dropZone, { dataTransfer: { files: [picture], types: ['Files'] } });
    expect(onFiles).toHaveBeenCalledTimes(2);
  });
});
