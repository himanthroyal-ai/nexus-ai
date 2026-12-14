'use client';

import { MESSAGE_MAX_CHARS } from '@nexus/shared';
import { PencilIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { ChatMessage } from '@/lib/chat/state';
import { BranchNav } from './branch-nav';
import { CopyButton } from './copy-button';
import { MessagePictures } from './picture-attachments';
import { useAutosize } from './use-autosize';

interface UserMessageProps {
  readonly message: ChatMessage;
  /** This message and its siblings: the versions an edit created. */
  readonly versions: readonly ChatMessage[];
  readonly editing: boolean;
  /** An answer is being written: editing and switching wait. */
  readonly busy: boolean;
  readonly onStartEdit: () => void;
  readonly onCancelEdit: () => void;
  readonly onSubmitEdit: (content: string) => void;
  readonly onSelectVersion: (version: ChatMessage) => void;
  /** Whose pictures these are: they are kept per signed-in user. */
  readonly userId: string | null;
}

/** A message the user sent: an outlined pill on the right, with copy, edit and versions. */
export function UserMessage({
  message,
  versions,
  editing,
  busy,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onSelectVersion,
  userId,
}: UserMessageProps) {
  if (editing) {
    return (
      <EditForm
        initial={message.content}
        pictures={message.images.length}
        onCancel={onCancelEdit}
        onSubmit={onSubmitEdit}
      />
    );
  }
  const index = versions.findIndex((version) => version.id === message.id);
  return (
    <div className="group flex flex-col items-end gap-1">
      <h2 className="sr-only">You said:</h2>
      <MessagePictures images={message.images} userId={userId} className="max-w-[85%]" />
      <div className="max-w-[85%] rounded-2xl border border-input bg-surface-2 px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap">
        {message.content}
      </div>
      <div className="flex items-center gap-0.5">
        <BranchNav
          index={index}
          count={versions.length}
          noun="message"
          disabled={busy}
          onSelect={(next) => {
            const version = versions[next];
            if (version) onSelectVersion(version);
          }}
        />
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
          <CopyButton text={message.content} label="Copy message" />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Edit message"
            disabled={busy}
            onClick={onStartEdit}
          >
            <PencilIcon aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function EditForm({
  initial,
  pictures,
  onCancel,
  onSubmit,
}: {
  readonly initial: string;
  /** How many pictures the message sent: the edit sends them again. */
  readonly pictures: number;
  readonly onCancel: () => void;
  readonly onSubmit: (content: string) => void;
}) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useAutosize(ref, text, 320);
  useEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  const content = text.trim();
  const submit = () => {
    if (content !== '') onSubmit(content);
  };

  return (
    <form
      className="ml-auto w-full max-w-[85%] rounded-2xl border border-ring/60 bg-surface-2 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor={id} className="sr-only">
        Edit your message
      </label>
      <textarea
        ref={ref}
        id={id}
        value={text}
        rows={1}
        maxLength={MESSAGE_MAX_CHARS}
        className="block w-full resize-none bg-transparent text-[15px] leading-relaxed outline-none"
        onChange={(event) => {
          setText(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="text-xs text-subtle-foreground">
          Sending starts a new branch; the original stays one click away.
          {pictures === 0
            ? null
            : pictures === 1
              ? ' Its picture is sent again.'
              : ` Its ${String(pictures)} pictures are sent again.`}
        </p>
        <div className="flex shrink-0 gap-1.5">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={content === ''}>
            Send
          </Button>
        </div>
      </div>
    </form>
  );
}
