'use client';

import { CheckIcon, CircleAlertIcon, PauseIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { sizeText } from '@/lib/documents/labels';
import { addFraction, addLabel } from '@/lib/documents/upload';
import { cn } from '@/lib/utils';
import type { UploadItem } from './documents-provider';

interface UploadListProps {
  readonly uploads: readonly UploadItem[];
  readonly onCancel: (key: string) => void;
  readonly onDismiss: (key: string) => void;
  readonly className?: string;
}

/** Files being added, with live progress, and how adding them ended. */
export function UploadList({ uploads, onCancel, onDismiss, className }: UploadListProps) {
  if (uploads.length === 0) return null;
  return (
    <ul aria-label="Files being added" className={cn('divide-y rounded-xl border', className)}>
      {uploads.map((upload) => (
        <UploadRow
          key={upload.key}
          upload={upload}
          onCancel={() => {
            onCancel(upload.key);
          }}
          onDismiss={() => {
            onDismiss(upload.key);
          }}
        />
      ))}
    </ul>
  );
}

function UploadRow({
  upload,
  onCancel,
  onDismiss,
}: {
  readonly upload: UploadItem;
  readonly onCancel: () => void;
  readonly onDismiss: () => void;
}) {
  const active = upload.status === 'queued' || upload.status === 'adding';
  const percent = upload.progress ? Math.round(addFraction(upload.progress) * 100) : 0;
  const waitingText = upload.progress
    ? addLabel(upload.progress)
    : upload.status === 'queued'
      ? 'Waiting for the files before it'
      : 'Starting…';
  return (
    <li className="flex items-start gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2 text-sm">
          <span className="truncate font-medium">{upload.name}</span>
          <span className="shrink-0 text-xs text-subtle-foreground">{sizeText(upload.size)}</span>
        </p>
        {active ? (
          <>
            <div
              role="progressbar"
              aria-label={`Adding ${upload.name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-valuetext={waitingText}
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3"
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
                style={{ width: `${String(percent)}%` }}
              />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{waitingText}</p>
          </>
        ) : (
          <Outcome upload={upload} />
        )}
      </div>
      {active ? (
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
          <span className="sr-only"> adding {upload.name}</span>
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Dismiss ${upload.name}`}
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}

function Outcome({ upload }: { readonly upload: UploadItem }) {
  switch (upload.status) {
    case 'ready':
      return (
        <p className="mt-1 flex items-center gap-1.5 text-xs text-success">
          <CheckIcon aria-hidden="true" className="size-3.5" />
          {upload.existed ? 'Already in your documents' : 'Added and ready to answer from'}
        </p>
      );
    case 'paused':
      return (
        <p className="mt-1 flex items-start gap-1.5 text-xs text-warning">
          <PauseIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>
            {upload.message} What’s indexed is kept: add the same file again then to go on.
          </span>
        </p>
      );
    case 'failed':
      return (
        <p role="alert" className="mt-1 flex items-start gap-1.5 text-xs text-destructive-text">
          <CircleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>{upload.message}</span>
        </p>
      );
    case 'cancelled':
      return <p className="mt-1 text-xs text-subtle-foreground">Cancelled</p>;
    default:
      return null;
  }
}
