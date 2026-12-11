'use client';

import { createContext, use, type ReactNode } from 'react';
import { useHealthCheck, type HealthCheck } from '@/hooks/use-health-check';

const HealthContext = createContext<HealthCheck | null>(null);

/** Runs one shared health check for the top-bar indicator and the status panel. */
export function HealthProvider({ children }: { children: ReactNode }) {
  const health = useHealthCheck();
  return <HealthContext value={health}>{children}</HealthContext>;
}

export function useHealth(): HealthCheck {
  const health = use(HealthContext);
  if (!health) throw new Error('useHealth must be used inside <HealthProvider>');
  return health;
}
