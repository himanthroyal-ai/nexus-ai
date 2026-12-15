'use client';

import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useAuth } from './auth-provider';
import { LoadingScreen, StatusScreen } from './status-screen';

/** `path?next=<the current page>`, leaving `next` out when it would just be the home page. */
export function withReturnPath(path: string): string {
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return here === '/' ? path : `${path}?next=${encodeURIComponent(here)}`;
}

/**
 * Renders its children only for a signed-in user who has finished onboarding. Everyone else is
 * sent to sign in or to onboarding, and comes back here afterwards. This only decides what to
 * show: the API checks the session itself on every request.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { state, reloadMe } = useAuth();
  const router = useRouter();

  const needsOnboarding = state.status === 'signed_in' && state.me?.onboarded === false;
  useEffect(() => {
    // The sign-in page also asks for the code of a two-factor sign-in.
    if (state.status === 'signed_out' || state.status === 'second_factor') {
      router.replace(withReturnPath('/sign-in'));
    } else if (needsOnboarding) router.replace(withReturnPath('/onboarding'));
  }, [state.status, needsOnboarding, router]);

  if (state.status === 'signed_in' && state.me?.onboarded) return children;

  if (state.status === 'unconfigured') {
    return (
      <StatusScreen
        title="Sign-in isn’t set up"
        description="This copy of NEXUS AI was built without its sign-in settings, so nobody can sign in yet."
      />
    );
  }

  if (state.status === 'signed_in' && state.meError) {
    return (
      <StatusScreen
        title="We couldn’t load your account"
        description="Check your connection and try again."
        action={
          <Button
            size="lg"
            onClick={() => {
              reloadMe();
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }

  return <LoadingScreen />;
}
