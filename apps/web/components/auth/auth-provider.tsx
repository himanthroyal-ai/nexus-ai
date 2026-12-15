'use client';

// Before any validation runs: see the module.
import '@/lib/zod-config';
import type { MeResponse } from '@nexus/shared';
import type { Session } from '@supabase/auth-js';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { fetchMe } from '@/lib/api';
import { authClient } from '@/lib/auth';
import { forgetDocumentFiles } from '@/lib/documents/file-cache';
import { forgetPictureFiles } from '@/lib/images/file-cache';
import { forgetStoredProject } from '@/lib/project-choice';
import { AUTH_CONFIGURED } from '@/lib/config';
import { needsSecondFactor } from '@/lib/two-factor';

export interface SignedInUser {
  id: string;
  email: string | null;
}

/** Who is signed in, and whether their session still needs its second factor. */
interface Signed {
  user: SignedInUser;
  secondFactor: boolean;
}

export type AuthState =
  /** Before the stored session has been read (always the case in prerendered HTML). */
  | { status: 'loading' }
  /** This build has no Supabase settings, so nobody can sign in. */
  | { status: 'unconfigured' }
  | { status: 'signed_out' }
  /**
   * Signed in, but the account has two-factor sign-in and this session hasn't entered the
   * code yet. Nothing loads until it has: the API would refuse.
   */
  | { status: 'second_factor'; user: SignedInUser }
  /** `me` is null while the account loads, or when loading it failed (`meError`). */
  | { status: 'signed_in'; user: SignedInUser; me: MeResponse | null; meError: unknown };

interface AuthContextValue {
  state: AuthState;
  /** Loads the account again, e.g. to retry after `meError`. */
  reloadMe: () => void;
  /** Replaces the account with a fresh copy the API returned (after onboarding). */
  setMe: (me: MeResponse) => void;
  /**
   * Changes the loaded account from its latest value, so changes saved at the same time
   * (on the Settings page, say) don't undo each other. Does nothing before it has loaded.
   */
  updateMe: (change: (me: MeResponse) => MeResponse) => void;
  /** Ends the session on this device (and revokes it on the server). */
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface Account {
  userId: string;
  me: MeResponse | null;
  error: unknown;
}

function toSigned(session: Session | null): Signed | null {
  if (!session) return null;
  return {
    user: { id: session.user.id, email: session.user.email ?? null },
    secondFactor: needsSecondFactor(session.access_token),
  };
}

function sameSigned(a: Signed | null | undefined, b: Signed | null): boolean {
  if (a === undefined) return false;
  if (a === null || b === null) return a === b;
  return (
    a.user.id === b.user.id && a.user.email === b.user.email && a.secondFactor === b.secondFactor
  );
}

/** Tracks the session and the signed-in user's account for the whole app. */
export function AuthProvider({ children }: { children: ReactNode }) {
  // undefined until the client has read the stored session.
  const [signed, setSigned] = useState<Signed | null | undefined>(undefined);
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    if (!AUTH_CONFIGURED) return;
    // Fires INITIAL_SESSION once the stored session is read, then on every sign-in, sign-out
    // and token refresh, including those made in other tabs. Only record state here: the
    // client is still busy while it calls this.
    const { data } = authClient().onAuthStateChange((_event, session) => {
      const next = toSigned(session);
      setSigned((current) => (sameSigned(current, next) ? current : next));
      // Files kept in this browser belong to whoever is signed in, and no one else.
      void forgetDocumentFiles(next?.user.id);
      void forgetPictureFiles(next?.user.id);
      // So does the project chosen last: signed out, nothing of the account stays here.
      if (next === null) forgetStoredProject();
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, []);

  // Load the account whenever the signed-in user changes, and again on request; not before
  // the second factor.
  const [attempt, setAttempt] = useState(0);
  const userId = signed && !signed.secondFactor ? signed.user.id : undefined;
  useEffect(() => {
    if (userId === undefined) return;
    const controller = new AbortController();
    fetchMe({ signal: controller.signal }).then(
      (me) => {
        setAccount({ userId, me, error: null });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setAccount({ userId, me: null, error });
      },
    );
    return () => {
      controller.abort();
    };
  }, [userId, attempt]);

  const reloadMe = useCallback(() => {
    setAccount(null);
    setAttempt((count) => count + 1);
  }, []);

  const setMe = useCallback(
    (me: MeResponse) => {
      if (userId === undefined) return;
      setAccount({ userId, me, error: null });
    },
    [userId],
  );

  const updateMe = useCallback(
    (change: (me: MeResponse) => MeResponse) => {
      if (userId === undefined) return;
      setAccount((current) =>
        current?.userId === userId && current.me
          ? { userId, me: change(current.me), error: null }
          : current,
      );
    },
    [userId],
  );

  const signOut = useCallback(async () => {
    // Removes the local session first, so this works offline too.
    await authClient().signOut({ scope: 'local' });
  }, []);

  const state = useMemo<AuthState>(() => {
    if (!AUTH_CONFIGURED) return { status: 'unconfigured' };
    if (signed === undefined) return { status: 'loading' };
    if (signed === null) return { status: 'signed_out' };
    if (signed.secondFactor) return { status: 'second_factor', user: signed.user };
    // An account loaded for a previous user never shows for the next one.
    const current = account?.userId === signed.user.id ? account : null;
    return {
      status: 'signed_in',
      user: signed.user,
      me: current?.me ?? null,
      meError: current?.error ?? null,
    };
  }, [signed, account]);

  const value = useMemo(
    () => ({ state, reloadMe, setMe, updateMe, signOut }),
    [state, reloadMe, setMe, updateMe, signOut],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
