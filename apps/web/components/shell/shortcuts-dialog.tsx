'use client';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { SHORTCUTS } from '@/lib/palette';
import { Keys, useReturnFocus } from './command-palette';

/** Every keyboard shortcut, opened with "?" or from the search palette. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const returnFocus = useReturnFocus();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" {...returnFocus}>
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogDescription>
          The keys NEXUS AI answers to. Press ? to see them again.
        </DialogDescription>
        {SHORTCUTS.map(({ where, keys }) => (
          <section key={where} aria-label={where}>
            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{where}</h3>
            <dl className="divide-y divide-border">
              {keys.map((shortcut) => (
                <div key={shortcut.does} className="flex items-center justify-between gap-4 py-2">
                  <dt className="min-w-0">{shortcut.does}</dt>
                  <dd className="shrink-0">
                    <Keys keys={shortcut.keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}
