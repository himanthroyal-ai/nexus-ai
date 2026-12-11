'use client';

import { MenuIcon, PanelLeftOpenIcon } from 'lucide-react';
import type { Ref } from 'react';
import { HealthIndicator } from '@/components/status/health-indicator';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { AccountMenu } from './account-menu';
import { BrandWordmark } from './brand';
import { SIDEBAR_ID } from './constants';

interface TopBarProps {
  sidebarCollapsed: boolean;
  drawerOpen: boolean;
  expandButtonRef: Ref<HTMLButtonElement>;
  onExpandSidebar: () => void;
  onOpenDrawer: () => void;
}

export function TopBar({
  sidebarCollapsed,
  drawerOpen,
  expandButtonRef,
  onExpandSidebar,
  onOpenDrawer,
}: TopBarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
      {/* Below md the sidebar is a drawer. */}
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

      {/* From md up, this button exists only while the sidebar column is collapsed. */}
      {sidebarCollapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={expandButtonRef}
              variant="ghost"
              size="icon"
              className="hidden md:inline-flex"
              aria-label="Expand sidebar"
              aria-controls={SIDEBAR_ID}
              onClick={onExpandSidebar}
            >
              <PanelLeftOpenIcon aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            Expand sidebar <kbd className="ml-1 font-mono text-[10px] opacity-70">Ctrl B</kbd>
          </TooltipContent>
        </Tooltip>
      ) : null}

      <BrandWordmark className={cn(!sidebarCollapsed && 'md:hidden')} />

      <div className="ml-auto flex items-center gap-1.5">
        <HealthIndicator />
        <ThemeToggle />
        <AccountMenu />
      </div>
    </header>
  );
}
