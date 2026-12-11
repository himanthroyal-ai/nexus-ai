import { LoaderCircleIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { BrandMark } from '@/components/shell/brand';

/** A full-page message: shown while the session loads, or when the app can't continue. */
export function StatusScreen({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <BrandMark className="size-10" />
      <div className="space-y-2">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="max-w-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </main>
  );
}

/** Shown in place of a page until it knows who is signed in. */
export function LoadingScreen({ label = 'Loading NEXUS AI' }: { label?: string }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-5 px-6">
      <BrandMark className="size-10" />
      <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
        <span>{label}…</span>
      </div>
    </div>
  );
}
