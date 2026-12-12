'use client';

import type { DailyUsage } from '@nexus/shared';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { fetchUsage } from '@/lib/api';

export interface UsageState {
  /** The last count loaded, and when; null until the first arrives. */
  readonly usage: DailyUsage | null;
  readonly checkedAt: Date | null;
  /** The last attempt failed: the count shown, if any, is older. */
  readonly failed: boolean;
  /** Loads the count again: after an answer, or a refused message. */
  readonly refresh: () => void;
}

const UsageContext = createContext<UsageState | null>(null);

/**
 * When the tab is shown again, the count is loaded again if it is older than this. There is
 * no polling: every check is a Worker request, and the free plan has 100k a day for everyone.
 */
const STALE_AFTER_MS = 5 * 60_000;
/** After midnight UTC, wait a moment before loading the new day's count. */
const AFTER_RESET_MS = 5_000;

interface Loaded {
  readonly usage: DailyUsage | null;
  readonly checkedAt: Date | null;
  readonly failed: boolean;
}

/** Today's answers against the daily cap, shared by the sidebar's meter and the chat screen. */
export function UsageProvider({ children }: { readonly children: ReactNode }) {
  const [loaded, setLoaded] = useState<Loaded>({ usage: null, checkedAt: null, failed: false });
  const inFlight = useRef<AbortController | null>(null);
  const loadedAt = useRef(0);

  const refresh = useCallback(() => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    fetchUsage({ signal: controller.signal }).then(
      (usage) => {
        if (controller.signal.aborted) return;
        loadedAt.current = Date.now();
        setLoaded({ usage, checkedAt: new Date(), failed: false });
      },
      () => {
        if (controller.signal.aborted) return;
        setLoaded((previous) => ({ ...previous, failed: true }));
      },
    );
  }, []);

  useEffect(() => {
    refresh();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - loadedAt.current >= STALE_AFTER_MS) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      inFlight.current?.abort();
    };
  }, [refresh]);

  // A new day starts a new count.
  const resetsAt = loaded.usage?.resetsAt;
  useEffect(() => {
    if (resetsAt === undefined) return;
    const timer = window.setTimeout(
      refresh,
      Math.max(Date.parse(resetsAt) - Date.now(), 0) + AFTER_RESET_MS,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [resetsAt, refresh]);

  const value = useMemo<UsageState>(() => ({ ...loaded, refresh }), [loaded, refresh]);
  return <UsageContext value={value}>{children}</UsageContext>;
}

export function useUsage(): UsageState {
  const value = use(UsageContext);
  if (!value) throw new Error('useUsage must be used inside <UsageProvider>');
  return value;
}
