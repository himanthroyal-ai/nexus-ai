import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandWordmark } from '@/components/shell/brand';
import { ThemeToggle } from '@/components/theme-toggle';

/** Page frame for the Terms of Use and the Privacy Notice. */
export function LegalFrame({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4 sm:px-6">
        <Link
          href="/"
          className="rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50"
        >
          <BrandWordmark />
          <span className="sr-only">, home</span>
        </Link>
        <ThemeToggle />
      </header>
      <main id="main" className="mx-auto max-w-3xl px-4 pt-6 pb-16 sm:px-6">
        {children}
      </main>
    </div>
  );
}

export function LegalDocument({
  title,
  updated,
  children,
}: {
  title: string;
  /** e.g. "11 December 2026". */
  updated: string;
  children: ReactNode;
}) {
  return (
    <article className="space-y-8 text-[15px] leading-7 text-muted-foreground">
      <header className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">{title}</h1>
        <p className="text-sm text-subtle-foreground">Last updated {updated}</p>
        <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
          <strong className="font-medium text-foreground">
            Draft for the development preview.
          </strong>{' '}
          This text will be reviewed before NEXUS AI opens to the public. If it changes in a way
          that matters, you will be asked to accept the new version.
        </p>
      </header>
      {children}
    </article>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

export function LegalList({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-5 marker:text-subtle-foreground">{children}</ul>;
}
