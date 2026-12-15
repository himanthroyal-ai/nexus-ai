import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandWordmark } from '@/components/shell/brand';
import { ThemeToggle } from '@/components/theme-toggle';

const linkClass =
  'rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50 focus-visible:outline-none';

/** The page around sign-in and onboarding: no sidebar, content centred. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between px-4 sm:px-6">
        <BrandWordmark />
        <ThemeToggle />
      </header>
      <main id="main" className="flex flex-1 flex-col items-center justify-center px-4 py-10">
        {children}
      </main>
      <footer className="flex justify-center gap-5 px-6 pb-6 text-xs text-subtle-foreground">
        <Link href="/terms" className={linkClass}>
          Terms of Use
        </Link>
        <Link href="/privacy" className={linkClass}>
          Privacy Notice
        </Link>
      </footer>
    </div>
  );
}

/** A heading and short description above a form or message. */
export function AuthHeading({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <div className="space-y-2 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
    </div>
  );
}
