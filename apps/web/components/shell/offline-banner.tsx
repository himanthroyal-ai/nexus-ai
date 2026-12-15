'use client';

import { WifiOffIcon } from 'lucide-react';
import { useOnline } from '@/lib/online';

/**
 * Says so while the browser is offline (UI_DESIGN: the offline state), under the top bar on
 * every page. What is on screen stays; requests made meanwhile fail and offer Try again. The
 * live region is always there, so the change is announced.
 */
export function OfflineBanner() {
  const online = useOnline();
  return (
    <div role="status" className="shrink-0 empty:hidden">
      {online ? null : (
        <p className="flex items-center justify-center gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2 text-center text-sm">
          <WifiOffIcon aria-hidden="true" className="size-4 shrink-0" />
          You’re offline. What’s here stays; NEXUS reconnects when your connection is back.
        </p>
      )}
    </div>
  );
}
