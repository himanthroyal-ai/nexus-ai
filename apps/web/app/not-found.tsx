import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandMark } from '@/components/shell/brand';
import { buttonVariants } from '@/components/ui/button';

export const metadata: Metadata = { title: 'Page not found' };

// Rendered into out/404.html, which the Worker serves for unknown paths. Keep it a Server
// Component: the root not-found file ships with every page.
export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <BrandMark className="size-10" />
      <div className="space-y-2">
        <p className="font-mono text-sm text-subtle-foreground">404</p>
        <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="max-w-sm text-muted-foreground">
          The page you were looking for doesn&apos;t exist or has moved.
        </p>
      </div>
      <Link href="/" className={buttonVariants({ size: 'lg' })}>
        Back to NEXUS AI
      </Link>
    </main>
  );
}
