'use client';

import { LayoutDashboardIcon, MessagesSquareIcon, PanelLeftCloseIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { BrandWordmark } from './brand';
import { SIDEBAR_ID } from './constants';

const NAV_ITEMS = [{ href: '/', label: 'Overview', icon: LayoutDashboardIcon }] as const;

interface SidebarContentProps {
  /** Desktop only: collapses the sidebar column. The drawer has its own close button. */
  onCollapse?: () => void;
  collapseButtonRef?: Ref<HTMLButtonElement>;
  /** Drawer only: close after following a link. */
  onNavigate?: () => void;
}

export function SidebarContent({ onCollapse, collapseButtonRef, onNavigate }: SidebarContentProps) {
  const pathname = usePathname();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 items-center justify-between gap-2 px-4">
        <Link
          href="/"
          onClick={onNavigate}
          className="rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <BrandWordmark />
          <span className="sr-only">, home</span>
        </Link>
        {onCollapse ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                ref={collapseButtonRef}
                variant="ghost"
                size="icon-sm"
                aria-label="Collapse sidebar"
                aria-controls={SIDEBAR_ID}
                onClick={onCollapse}
              >
                <PanelLeftCloseIcon aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              Collapse sidebar <kbd className="ml-1 font-mono text-[10px] opacity-70">Ctrl B</kbd>
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      <nav aria-label="Main" className="px-3 pt-2">
        <ul className="space-y-0.5">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href;
            return (
              <li key={href}>
                <Link
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                    active && 'bg-sidebar-accent text-sidebar-accent-foreground',
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <section aria-labelledby="sidebar-chats-heading" className="mt-6 min-h-0 flex-1 px-3">
        <h2
          id="sidebar-chats-heading"
          className="px-2.5 text-[11px] font-semibold tracking-wider text-subtle-foreground uppercase"
        >
          Chats
        </h2>
        <div className="mt-2 flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
          <MessagesSquareIcon className="size-5 text-subtle-foreground" aria-hidden="true" />
          <p className="text-[13px] text-muted-foreground">
            Your conversations will appear here once chat is available.
          </p>
        </div>
      </section>

      <div className="border-t border-sidebar-border px-4 py-3 text-xs text-subtle-foreground">
        Development preview · free tier
      </div>
    </div>
  );
}
