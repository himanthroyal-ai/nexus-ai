'use client';

import { MoonIcon, SunIcon } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { applyTheme, readTheme, THEME_STORAGE_KEY, type Theme } from '@/lib/theme';

function subscribe(onChange: () => void): () => void {
  // The theme lives on <html>; watch it so every toggle instance stays in sync.
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  // Follow theme changes made in other tabs.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY) return;
    if (event.newValue === 'light' || event.newValue === 'dark') applyTheme(event.newValue);
  };
  window.addEventListener('storage', onStorage);

  return () => {
    observer.disconnect();
    window.removeEventListener('storage', onStorage);
  };
}

// The prerendered HTML can't know the stored theme, so it renders a neutral label first.
const getServerSnapshot = (): Theme | null => null;

export function ThemeToggle() {
  const theme = useSyncExternalStore<Theme | null>(subscribe, readTheme, getServerSnapshot);
  const next: Theme = theme === 'light' ? 'dark' : 'light';
  const label = theme === null ? 'Change theme' : `Switch to ${next} theme`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          onClick={() => {
            applyTheme(next);
          }}
        >
          {/* Icons swap via CSS so the first paint is right before hydration. */}
          <SunIcon className="hidden dark:block" aria-hidden="true" />
          <MoonIcon className="dark:hidden" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
