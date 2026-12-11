import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SignInPanel, SignInSkeleton } from '@/components/auth/sign-in-panel';

export const metadata: Metadata = { title: 'Sign in' };

export default function SignInPage() {
  // The panel reads ?next=, which only exists in the browser.
  return (
    <Suspense fallback={<SignInSkeleton />}>
      <SignInPanel />
    </Suspense>
  );
}
