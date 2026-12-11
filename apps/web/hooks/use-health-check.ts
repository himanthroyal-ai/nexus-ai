'use client';

import type { HealthResponse } from '@nexus/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchHealth } from '@/lib/api';

export type HealthStatus = 'checking' | 'operational' | 'unreachable';

export interface HealthSnapshot {
  status: HealthStatus;
  /** Last successful response; kept while re-checking or after a later failure. */
  data: HealthResponse | null;
  latencyMs: number | null;
  error: string | null;
  checkedAt: Date | null;
}

export interface HealthCheck extends HealthSnapshot {
  recheck: () => void;
}

/**
 * Re-check when the tab becomes visible again, at most this often. There is deliberately no
 * polling: every check is a Worker request, and the free plan allows 100k a day for everyone.
 */
const STALE_AFTER_MS = 60_000;

const INITIAL: HealthSnapshot = {
  status: 'checking',
  data: null,
  latencyMs: null,
  error: null,
  checkedAt: null,
};

export function describeHealthError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.body ? error.body.message : `The API answered with HTTP ${String(error.status)}.`;
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return 'The API did not answer within 5 seconds.';
  }
  return 'Could not reach the API. Check your connection or try again.';
}

export function useHealthCheck(): HealthCheck {
  const [snapshot, setSnapshot] = useState<HealthSnapshot>(INITIAL);
  const inFlight = useRef<AbortController | null>(null);
  const lastCheckedAt = useRef(0);

  const run = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const startedAt = performance.now();

    try {
      const data = await fetchHealth({ signal: controller.signal });
      if (controller.signal.aborted) return;
      setSnapshot({
        status: 'operational',
        data,
        latencyMs: Math.round(performance.now() - startedAt),
        error: null,
        checkedAt: new Date(),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setSnapshot((previous) => ({
        status: 'unreachable',
        data: previous.data,
        latencyMs: null,
        error: describeHealthError(error),
        checkedAt: new Date(),
      }));
    } finally {
      lastCheckedAt.current = Date.now();
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, []);

  const recheck = useCallback(() => {
    setSnapshot((previous) => ({ ...previous, status: 'checking' }));
    void run();
  }, [run]);

  useEffect(() => {
    void run();

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckedAt.current >= STALE_AFTER_MS) void run();
    };
    const onOnline = () => void run();

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      inFlight.current?.abort();
    };
  }, [run]);

  return { ...snapshot, recheck };
}
