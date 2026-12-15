'use client';

import { MenuIcon, SearchIcon } from 'lucide-react';
import { HealthIndicator } from '@/components/status/health-indicator';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { AccountMenu } from './account-menu';
import { BrandWordmark } from './brand';
import { Keys } from './command-palette';

interface TopBarProps {
  /** From 1280 px the full sidebar column shows the brand, unless it is collapsed to the rail. */
  sidebarCollapsed: boolean;
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  onOpenSearch: () => void;
}

export function TopBar({ sidebarCollapsed, drawerOpen, onOpenDrawer, onOpenSearch }: TopBarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
      {/* Below md the sidebar is a drawer; from md the rail has this button. */}
      <Button
        variant="ghost"
        size="icon"
        className="md:hidden"
        aria-label="Open navigation"
        aria-haspopup="dialog"
        aria-expanded={drawerOpen}
        onClick={onOpenDrawer}
      >
        <MenuIcon aria-hidden="true" />
      </Button>

      <BrandWordmark className={cn(!sidebarCollapsed && 'xl:hidden')} />

      <div className="ml-auto flex items-center gap-1.5">
        {/* The palette also opens with Ctrl/⌘ + K. On a phone, the button is an icon. */}
        <Button
          variant="outline"
          size="sm"
          className="hidden text-muted-foreground sm:inline-flex"
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+K Meta+K"
          onClick={onOpenSearch}
        >
          <SearchIcon aria-hidden="true" />
          Search
          <Keys keys={['mod', 'K']} className="ml-2" aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="sm:hidden"
          aria-label="Search"
          aria-haspopup="dialog"
          onClick={onOpenSearch}
        >
          <SearchIcon aria-hidden="true" />
        </Button>
        <HealthIndicator />
        <ThemeToggle />
        <AccountMenu />
      </div>
    </header>
  );
}
