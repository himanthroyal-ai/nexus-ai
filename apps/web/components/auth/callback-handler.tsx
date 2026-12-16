'use client';

import {
  isAuthApiError,
  isAuthPKCECodeVerifierMissingError,
  isAuthRetryableFetchError,
} from '@supabase/auth-js';
import { LoaderCircleIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import { browser } from 'react-dom';
import { buttonVariants } from '@/components/ui/button';
import { authClient, takeReturnPath } from '@/lib/auth';
import { AuthHeading } from './auth-frame';

// A code can be exchanged only once. React runs effects twice in development, so both runs
// share one exchange per code.
const exchanges = new Map<string, Promise<unknown>>();

function exchangeOnce(code: string): Promise<unknown> {
  let pending = exchanges.get(code);
  if (!pending) {
    pending = authClient()
      .exchangeCodeForSession(code)
      .then(({ error }) => error);
    exchanges.set(code, pending);
  }
  return pending;
}

/**
 * Our own wording for each failure. The provider's error_description is never shown: anyone
 * can put any text in a link to this page. A sign-up refused by the invite list comes back as
 * access_denied too (supabase/migrations/20261216060000_invite_only_signup.sql).
 */
export function describeProviderError(code: string): string {
  return code === 'access_denied'
    ? 'The sign-in was cancelled or not allowed. NEXUS AI is invite-only for now: if this is ' +
        'your first sign-in, ask its owner for an invite.'
    : 'The provider couldn’t complete the sign-in.';
}

export function describeExchangeError(error: unknown): string {
  if (isAuthPKCECodeVerifierMissingError(error)) {
    return 'This sign-in was started in another browser or tab, or it has already been used.';
  }
  if (isAuthRetryableFetchError(error)) {
    return 'We couldn’t reach the sign-in service. Check your connection.';
  }
  if (isAuthApiError(error) && error.status < 500) {
    return 'This sign-in link has expired or was already used.';
  }
  return 'Something went wrong while signing you in.';
}

type Callback = { code: string; failure: null } | { code: null; failure: string };

/** What the provider sent back in the address. */
function readCallback(location: Location): Callback {
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const providerError = query.get('error') ?? fragment.get('error');
  if (providerError !== null) return { code: null, failure: describeProviderError(providerError) };
  const code = query.get('code');
  if (!code) return { code: null, failure: 'This sign-in link is incomplete.' };
  return { code, failure: null };
}

export function CallbackHandler() {
  // Renders in the browser only: everything here depends on the address.
  use(browser('The sign-in callback reads the one-time code from the address.'));

  const router = useRouter();
  const [callback] = useState(() => readCallback(window.location));
  const [exchangeFailure, setExchangeFailure] = useState<string | null>(null);

  const { code } = callback;
  useEffect(() => {
    if (code === null) return;
    let active = true;
    const finish = (error: unknown) => {
      if (!active) return;
      if (error) setExchangeFailure(describeExchangeError(error));
      else router.replace(takeReturnPath());
    };
    void exchangeOnce(code).then(finish, finish);
    return () => {
      active = false;
    };
  }, [code, router]);

  const failure = callback.failure ?? exchangeFailure;
  if (failure === null) return <CallbackPending />;

  return (
    <div className="w-full max-w-sm space-y-6 text-center">
      <AuthHeading title="Sign-in didn’t finish" description={failure} />
      <Link href="/sign-in" className={buttonVariants({ size: 'lg' })}>
        Back to sign in
      </Link>
    </div>
  );
}

export function CallbackPending() {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
      Signing you in…
    </div>
  );
}
