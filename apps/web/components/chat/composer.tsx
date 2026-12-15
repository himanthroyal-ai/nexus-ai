'use client';

import { MESSAGE_MAX_CHARS } from '@nexus/shared';
import { ArrowUpIcon, LoaderCircleIcon, SquareIcon } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAutosize } from './use-autosize';

interface ComposerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSend: (content: string) => void;
  readonly onStop: () => void;
  /** An answer is being written: the send button becomes stop. */
  readonly busy: boolean;
  readonly stopping: boolean;
  /** Sending waits, e.g. while the conversation loads or is being created. */
  readonly waiting?: boolean;
  /** ↑ in an empty composer edits the last message. */
  readonly onEditLast?: (() => void) | undefined;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Controls at the start of the bottom row, such as the model picker. */
  readonly controls?: ReactNode;
  /** Controls just before the send button, such as the microphone. */
  readonly beside?: ReactNode;
  /** The microphone is recording: on a phone its clock takes the controls' room. */
  readonly recording?: boolean;
  /** Shown above where the message is written, such as the documents it is answered from. */
  readonly above?: ReactNode;
  readonly placeholder?: string;
  /** Files pasted or dropped into the message box, to attach. */
  readonly onFiles?: ((files: readonly File[]) => void) | undefined;
  /**
   * Why sending waits, such as being offline or today's messages used up: said above the box,
   * which keeps what is written. Null while messages can be sent.
   */
  readonly held?: ReactNode;
}

const hasFiles = (transfer: DataTransfer) => Array.from(transfer.types).includes('Files');

/** Where messages are written. Enter sends, Shift+Enter starts a new line, Esc stops. */
export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  busy,
  stopping,
  waiting = false,
  onEditLast,
  textareaRef,
  controls,
  beside,
  recording = false,
  above,
  placeholder = 'Ask anything',
  onFiles,
  held = null,
}: ComposerProps) {
  useAutosize(textareaRef, value);
  const content = value.trim();
  const isHeld = held !== null;
  const canSend = !busy && !waiting && !isHeld && content !== '';
  const nearLimit = value.length > MESSAGE_MAX_CHARS * 0.9;

  const send = () => {
    if (canSend) onSend(content);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {/* Always there, so a reason appearing is announced. */}
      <div role="status" className="empty:hidden">
        {isHeld ? (
          <div
            id="composer-held"
            className="mb-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm"
          >
            {held}
          </div>
        ) : null}
      </div>
      <div
        className="rounded-2xl border border-input bg-surface-2 transition-colors focus-within:border-ring/60"
        onDragOver={(event) => {
          if (onFiles && hasFiles(event.dataTransfer)) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!onFiles || event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          onFiles(Array.from(event.dataTransfer.files));
        }}
      >
        {above}
        <label htmlFor="composer-input" className="sr-only">
          Message NEXUS
        </label>
        <textarea
          id="composer-input"
          ref={textareaRef}
          value={value}
          rows={1}
          placeholder={placeholder}
          maxLength={MESSAGE_MAX_CHARS}
          aria-describedby={isHeld ? 'composer-held' : undefined}
          className="block w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-subtle-foreground"
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onPaste={(event) => {
            // Text pastes as text (an office app copies a picture of it too); a copied picture
            // or file on its own is attached.
            const { files } = event.clipboardData;
            if (!onFiles || files.length === 0) return;
            if (event.clipboardData.getData('text/plain') !== '') return;
            event.preventDefault();
            onFiles(Array.from(files));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            } else if (event.key === 'Escape' && busy) {
              event.preventDefault();
              onStop();
            } else if (event.key === 'ArrowUp' && value === '' && !busy && onEditLast) {
              event.preventDefault();
              onEditLast();
            }
          }}
        />
        <div className="flex items-center gap-3 px-3 pb-3">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <div className={cn('contents', recording && 'max-sm:hidden')}>{controls}</div>
          </div>
          {nearLimit ? (
            <span
              className={cn(
                'text-xs tabular-nums',
                value.length >= MESSAGE_MAX_CHARS
                  ? 'text-destructive-text'
                  : 'text-subtle-foreground',
              )}
            >
              {value.length.toLocaleString()} / {MESSAGE_MAX_CHARS.toLocaleString()}
            </span>
          ) : null}
          {beside}
          {busy ? (
            <Button
              type="button"
              size="icon"
              className="rounded-full"
              aria-label={stopping ? 'Stopping the answer' : 'Stop the answer'}
              disabled={stopping}
              onClick={onStop}
            >
              <SquareIcon aria-hidden="true" className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              className="rounded-full"
              aria-label="Send message"
              disabled={!canSend}
            >
              {waiting && content !== '' ? (
                <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
              ) : (
                <ArrowUpIcon aria-hidden="true" />
              )}
            </Button>
          )}
        </div>
      </div>
      <p className="mt-2 text-center text-[11px] text-subtle-foreground">
        NEXUS can make mistakes. Check important information.
      </p>
    </form>
  );
}
