'use client';

import { LoaderCircleIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  accountJustDeleted,
  enabledProviders,
  forgetAccountDeleted,
  OAUTH_PROVIDERS,
  safeReturnPath,
  signInWith,
  type OAuthProviderId,
} from '@/lib/auth';
import { AUTH_CONFIGURED } from '@/lib/config';
import { AuthHeading } from './auth-frame';
import { useAuth } from './auth-provider';
import { ProviderIcon } from './provider-icons';
import { SecondFactorPanel } from './second-factor-panel';

type Providers =
  { status: 'loading' } | { status: 'ready'; ids: OAuthProviderId[] } | { status: 'failed' };

const inlineLink =
  'rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50 focus-visible:outline-none';

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export function SignInPanel() {
  const next = safeReturnPath(useSearchParams().get('next'));
  const { state } = useAuth();
  const router = useRouter();
  const [providers, setProviders] = useState<Providers>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<OAuthProviderId | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Read while rendering, forgotten once shown, so a reload doesn't say it again.
  const [deleted] = useState(accountJustDeleted);
  useEffect(() => {
    if (deleted) forgetAccountDeleted();
  }, [deleted]);

  // Already signed in (say, the back button after signing in): carry on.
  useEffect(() => {
    if (state.status === 'signed_in') router.replace(next);
  }, [state.status, next, router]);

  // Offer only the providers the auth server has switched on.
  useEffect(() => {
    if (!AUTH_CONFIGURED) return;
    const controller = new AbortController();
    enabledProviders(controller.signal).then(
      (ids) => {
        setProviders({ status: 'ready', ids });
      },
      () => {
        if (!controller.signal.aborted) setProviders({ status: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  // Coming back from the provider with the back button restores this page as it was left.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(null);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  async function start(provider: OAuthProviderId) {
    setPending(provider);
    setFailure(null);
    try {
      // Leaves for the provider's consent page.
      await signInWith(provider, next);
    } catch {
      setPending(null);
      setFailure('We couldn’t start the sign-in. Please try again.');
    }
  }

  let body: ReactNode;
  if (!AUTH_CONFIGURED) {
    body = <Notice>Sign-in isn’t set up for this copy of NEXUS AI yet.</Notice>;
  } else if (providers.status === 'loading') {
    body = (
      <div
        role="status"
        className="flex h-24 items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
        Loading sign-in options…
      </div>
    );
  } else if (providers.status === 'failed') {
    body = (
      <div className="space-y-3">
        <Notice>We couldn’t reach the sign-in service. Check your connection and try again.</Notice>
        <Button
          variant="outline"
          size="lg"
          className="w-full"
          onClick={() => {
            setProviders({ status: 'loading' });
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else if (providers.ids.length === 0) {
    body = <Notice>No sign-in method is switched on yet. Please check back soon.</Notice>;
  } else {
    body = (
      <div className="space-y-3">
        {OAUTH_PROVIDERS.filter(({ id }) => providers.ids.includes(id)).map(({ id, label }) => (
          <Button
            key={id}
            variant="outline"
            className="h-11 w-full gap-3 text-[15px]"
            disabled={pending !== null}
            aria-busy={pending === id}
            onClick={() => {
              void start(id);
            }}
          >
            {pending === id ? (
              <LoaderCircleIcon className="size-[18px] animate-spin" aria-hidden="true" />
            ) : (
              <ProviderIcon provider={id} />
            )}
            Continue with {label}
          </Button>
        ))}
        {failure ? (
          <p role="alert" className="text-center text-sm text-destructive-text">
            {failure}
          </p>
        ) : null}
      </div>
    );
  }

  // Signed in, with the code from the authenticator app still to come.
  if (state.status === 'second_factor') return <SecondFactorPanel />;

  return (
    <div className="w-full max-w-sm space-y-6">
      <AuthHeading
        title="Sign in to NEXUS AI"
        description="NEXUS AI is free and invite-only for now: sign in with the email address you were invited with."
      />
      {deleted ? (
        <p role="status" className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
          Your account and everything in it have been deleted.
        </p>
      ) : null}
      <div className="rounded-2xl border border-border bg-card p-5 shadow-xs sm:p-6">{body}</div>
      <p className="text-center text-xs leading-relaxed text-subtle-foreground">
        By continuing, you agree to the{' '}
        <Link href="/terms" className={inlineLink}>
          Terms of Use
        </Link>{' '}
        and confirm you have read the{' '}
        <Link href="/privacy" className={inlineLink}>
          Privacy Notice
        </Link>
        .
      </p>
    </div>
  );
}

/** What the page shows before the browser takes over (prerendered HTML). */
export function SignInSkeleton() {
  return (
    <div className="w-full max-w-sm space-y-6">
      <AuthHeading
        title="Sign in to NEXUS AI"
        description="NEXUS AI is free and invite-only for now: sign in with the email address you were invited with."
      />
      <div className="h-[106px] rounded-2xl border border-border bg-card" />
    </div>
  );
}
