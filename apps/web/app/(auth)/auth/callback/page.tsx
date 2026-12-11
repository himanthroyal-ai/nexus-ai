import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CallbackHandler, CallbackPending } from '@/components/auth/callback-handler';

export const metadata: Metadata = {
  title: 'Signing in',
  // The provider sends people back here with a one-time code in the address.
  referrer: 'no-referrer',
};

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={<CallbackPending />}>
      <CallbackHandler />
    </Suspense>
  );
}
