'use client';

import { IMAGE_LIMITS, IMAGE_PROBLEMS, type MessageImage } from '@nexus/shared';
import { ImageOffIcon, LoaderCircleIcon, XIcon } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useCallback, useEffect, useRef, useState } from 'react';

/*
 * Pictures are shown from object URLs of private files in this browser: next/image has nothing
 * to optimize there (and this static site has no image server), so plain <img> elements it is.
 */
/* eslint-disable @next/next/no-img-element */
import { Button } from '@/components/ui/button';
import { attachFailureMessage, attachPicture, type AttachDependencies } from '@/lib/images/attach';
import { deleteAttachment } from '@/lib/images/api';
import { pictureUrl } from '@/lib/images/file-cache';
import { cn } from '@/lib/utils';

/** A picture in the message box: being attached, ready to send, or not attached. */
export interface PictureItem {
  readonly key: string;
  readonly name: string;
  readonly status: 'adding' | 'ready' | 'failed';
  /** The share uploaded, 0 to 1. */
  readonly progress: number;
  /**
   * An object URL of the picture as it will be uploaded, once the browser has read it (null
   * until then, and for one it couldn't read).
   */
  readonly previewUrl: string | null;
  readonly image: MessageImage | null;
  /** The file as uploaded: shown in the sent message without downloading it. */
  readonly file: Blob | null;
  readonly message: string | null;
}

/** Pictures ready to send with a message. */
export interface ReadyPicture {
  readonly image: MessageImage;
  readonly file: Blob;
}

export interface PicturesState {
  readonly items: readonly PictureItem[];
  /** Attaches picked pictures, up to IMAGE_LIMITS.maxPerMessage in all. */
  readonly attach: (files: readonly File[]) => void;
  /** Takes a picture away: stops attaching it, or deletes it unsent. */
  readonly remove: (key: string) => void;
  /** Hands the ready pictures to a message being sent; the message box no longer has them. */
  readonly take: () => readonly ReadyPicture[];
  /** Puts pictures back, as a refused message's: unless others were attached meanwhile. */
  readonly restore: (pictures: readonly ReadyPicture[]) => void;
  /** A picture is still being attached: the message waits for it. */
  readonly adding: boolean;
  readonly ready: number;
}

let nextKey = 0;
const newKey = () => {
  nextKey += 1;
  return `picture-${String(nextKey)}`;
};

const objectUrl = (file: Blob) => {
  try {
    return URL.createObjectURL(file);
  } catch {
    return null;
  }
};

const release = (item: PictureItem) => {
  if (item.previewUrl !== null) URL.revokeObjectURL(item.previewUrl);
};

/** Pictures attached in the message box, until a message sends them. */
export function usePictureAttachments(
  dependencies?: Partial<AttachDependencies> & { readonly discard?: typeof deleteAttachment },
): PicturesState {
  const [items, setItems] = useState<readonly PictureItem[]>([]);
  // The list as changed last, read by the callbacks (two picks in one moment both count) and
  // when leaving: pictures still here are never sent, so they are deleted.
  const current = useRef<readonly PictureItem[]>([]);
  const commit = useCallback((next: readonly PictureItem[]) => {
    current.current = next;
    setItems(next);
  }, []);
  const controllers = useRef(new Map<string, AbortController>());
  const deps = useRef(dependencies);
  useEffect(() => {
    deps.current = dependencies;
  });
  const discard = useCallback((id: string) => {
    void (deps.current?.discard ?? deleteAttachment)(id).catch(() => undefined);
  }, []);

  const update = useCallback(
    (key: string, change: Partial<PictureItem>) => {
      commit(current.current.map((item) => (item.key === key ? { ...item, ...change } : item)));
    },
    [commit],
  );

  const attach = useCallback(
    (files: readonly File[]) => {
      const room =
        IMAGE_LIMITS.maxPerMessage -
        current.current.filter((item) => item.status !== 'failed').length;
      const added = files.map((file, index): PictureItem => {
        const base = {
          key: newKey(),
          name: file.name === '' ? 'Pasted picture' : file.name,
          progress: 0,
          previewUrl: null,
          image: null,
          file: null,
        };
        return index < room
          ? { ...base, status: 'adding', message: null }
          : { ...base, status: 'failed', message: IMAGE_PROBLEMS.too_many };
      });
      commit([...current.current, ...added]);
      added.forEach((item, index) => {
        const file = files[index];
        if (item.status !== 'adding' || !file) return;
        const controller = new AbortController();
        controllers.current.set(item.key, controller);
        attachPicture(file, {
          signal: controller.signal,
          onProgress: (fraction) => {
            update(item.key, { progress: fraction });
          },
          onPrepared: (prepared) => {
            if (!controller.signal.aborted) update(item.key, { previewUrl: objectUrl(prepared) });
          },
          ...(deps.current ? { dependencies: deps.current } : {}),
        }).then(
          (attached) => {
            controllers.current.delete(item.key);
            if (controller.signal.aborted) {
              discard(attached.image.id);
              return;
            }
            update(item.key, {
              status: 'ready',
              progress: 1,
              image: attached.image,
              file: attached.file,
            });
          },
          (error: unknown) => {
            controllers.current.delete(item.key);
            if (controller.signal.aborted) return;
            update(item.key, { status: 'failed', message: attachFailureMessage(error) });
          },
        );
      });
    },
    [commit, update, discard],
  );

  const remove = useCallback(
    (key: string) => {
      const item = current.current.find((entry) => entry.key === key);
      if (!item) return;
      controllers.current.get(key)?.abort();
      controllers.current.delete(key);
      if (item.status === 'ready' && item.image) discard(item.image.id);
      release(item);
      commit(current.current.filter((entry) => entry.key !== key));
    },
    [commit, discard],
  );

  const take = useCallback(() => {
    const ready = current.current.flatMap((item) =>
      item.status === 'ready' && item.image && item.file
        ? [{ item, picture: { image: item.image, file: item.file } }]
        : [],
    );
    const taken = new Set(ready.map(({ item }) => item.key));
    ready.forEach(({ item }) => {
      release(item);
    });
    commit(current.current.filter((item) => !taken.has(item.key)));
    return ready.map(({ picture }) => picture);
  }, [commit]);

  const restore = useCallback(
    (pictures: readonly ReadyPicture[]) => {
      if (pictures.length === 0 || current.current.some((item) => item.status !== 'failed')) return;
      const back = pictures.map((picture, index): PictureItem => ({
        key: newKey(),
        name: `Picture ${String(index + 1)}`,
        status: 'ready',
        progress: 1,
        previewUrl: objectUrl(picture.file),
        image: picture.image,
        file: picture.file,
        message: null,
      }));
      current.current.forEach(release);
      commit(back);
    },
    [commit],
  );

  // Leaving the screen: pictures being attached stop, and those not sent are deleted.
  useEffect(() => {
    const running = controllers.current;
    return () => {
      for (const controller of running.values()) controller.abort();
      running.clear();
      for (const item of current.current) {
        if (item.status === 'ready' && item.image) discard(item.image.id);
        release(item);
      }
      current.current = [];
    };
  }, [discard]);

  return {
    items,
    attach,
    remove,
    take,
    restore,
    adding: items.some((item) => item.status === 'adding'),
    ready: items.filter((item) => item.status === 'ready').length,
  };
}

/** The pictures in the message box, above where the message is written. */
export function PictureChips({ pictures }: { readonly pictures: PicturesState }) {
  const { items, remove } = pictures;
  if (items.length === 0) return null;
  const problems = items.filter((item) => item.status === 'failed');
  return (
    <div className="px-3 pt-3">
      <ul aria-label="Pictures to send" className="flex flex-wrap gap-2">
        {items.map((item) => (
          <li
            key={item.key}
            className={cn(
              'relative size-16 shrink-0 overflow-hidden rounded-xl border bg-surface-3/60',
              item.status === 'failed' ? 'border-destructive/50' : 'border-border',
            )}
          >
            {item.previewUrl === null ? (
              <span role="img" aria-label={item.name} className="absolute inset-0 flex">
                {item.status === 'adding' ? null : (
                  <ImageOffIcon
                    aria-hidden="true"
                    className="m-auto size-5 text-subtle-foreground"
                  />
                )}
              </span>
            ) : (
              <img
                src={item.previewUrl}
                alt={item.name}
                className={cn(
                  'size-full object-cover',
                  item.status === 'adding' && 'opacity-60',
                  item.status === 'failed' && 'opacity-40 grayscale',
                )}
              />
            )}
            {item.status === 'adding' ? (
              <span
                role="progressbar"
                aria-label={`Attaching ${item.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(item.progress * 100)}
                className="absolute inset-0 flex items-center justify-center bg-background/30"
              >
                <LoaderCircleIcon aria-hidden="true" className="size-5 animate-spin" />
              </span>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="icon-xs"
              className="absolute top-1 right-1 size-5 rounded-full bg-background/80 [&_svg]:size-3"
              aria-label={
                item.status === 'adding' ? `Stop attaching ${item.name}` : `Remove ${item.name}`
              }
              onClick={() => {
                remove(item.key);
              }}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      {problems.length > 0 ? (
        <div role="alert" className="mt-1.5 text-xs text-destructive-text">
          {problems.map((item) => (
            <p key={item.key}>
              {item.name}: {item.message}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Loads a sent picture's file: from this tab or browser if seen before, else downloaded. */
function usePictureUrl(userId: string | null, imageId: string) {
  const [state, setState] = useState<{ id: string; url: string | null; failed: boolean }>({
    id: imageId,
    url: null,
    failed: false,
  });
  useEffect(() => {
    if (userId === null) return;
    let live = true;
    pictureUrl(userId, imageId).then(
      (url) => {
        if (live) setState({ id: imageId, url, failed: false });
      },
      () => {
        if (live) setState({ id: imageId, url: null, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [userId, imageId]);
  return state.id === imageId ? state : { id: imageId, url: null, failed: false };
}

/** The pictures a message sent, in its order; each opens at full size. */
export function MessagePictures({
  images,
  userId,
  className,
}: {
  readonly images: readonly MessageImage[];
  readonly userId: string | null;
  readonly className?: string;
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (images.length === 0) return null;
  const label = (index: number) =>
    images.length === 1
      ? 'Picture you sent'
      : `Picture ${String(index + 1)} of ${String(images.length)}`;
  const shown = open === null ? undefined : images[open];
  return (
    <>
      <ul aria-label="Pictures sent" className={cn('flex flex-wrap justify-end gap-2', className)}>
        {images.map((image, index) => (
          <li key={image.id}>
            <Thumbnail
              image={image}
              userId={userId}
              label={label(index)}
              onOpen={() => {
                setOpen(index);
              }}
            />
          </li>
        ))}
      </ul>
      <DialogPrimitive.Root
        open={shown !== undefined}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70 data-open:animate-in data-open:fade-in-0" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 outline-none sm:p-10"
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(null);
            }}
          >
            <DialogPrimitive.Title className="sr-only">
              {open === null ? 'Picture' : label(open)}
            </DialogPrimitive.Title>
            {shown ? <FullPicture image={shown} userId={userId} label={label(open ?? 0)} /> : null}
            <DialogPrimitive.Close asChild>
              <Button
                variant="secondary"
                size="icon"
                className="absolute top-4 right-4 rounded-full"
                aria-label="Close the picture"
              >
                <XIcon aria-hidden="true" />
              </Button>
            </DialogPrimitive.Close>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}

function Thumbnail({
  image,
  userId,
  label,
  onOpen,
}: {
  readonly image: MessageImage;
  readonly userId: string | null;
  readonly label: string;
  readonly onOpen: () => void;
}) {
  const { url, failed } = usePictureUrl(userId, image.id);
  // Its own shape, within a box at most 12rem wide and 10rem high.
  const scale = Math.min(192 / image.width, 160 / image.height, 1);
  const style = {
    width: `${String(Math.max(48, Math.round(image.width * scale)))}px`,
    height: `${String(Math.max(48, Math.round(image.height * scale)))}px`,
  };
  if (failed) {
    return (
      <div
        role="img"
        aria-label={`${label} (couldn’t be loaded)`}
        style={style}
        className="flex items-center justify-center rounded-xl border border-border bg-surface-2 text-subtle-foreground"
      >
        <ImageOffIcon aria-hidden="true" className="size-5" />
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-label={`Open ${label.toLowerCase()}`}
      style={style}
      className="block overflow-hidden rounded-xl border border-border bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={onOpen}
    >
      {url === null ? (
        <span className="block size-full animate-pulse" aria-hidden="true" />
      ) : (
        <img src={url} alt={label} className="size-full object-cover" />
      )}
    </button>
  );
}

function FullPicture({
  image,
  userId,
  label,
}: {
  readonly image: MessageImage;
  readonly userId: string | null;
  readonly label: string;
}) {
  const { url, failed } = usePictureUrl(userId, image.id);
  if (failed) return <p className="text-sm text-white">The picture couldn’t be loaded.</p>;
  if (url === null) {
    return (
      <span role="status" className="text-white">
        <LoaderCircleIcon aria-hidden="true" className="size-6 animate-spin" />
        <span className="sr-only">Loading the picture…</span>
      </span>
    );
  }
  return (
    <img
      src={url}
      alt={label}
      width={image.width}
      height={image.height}
      className="max-h-full max-w-full rounded-lg object-contain"
    />
  );
}
