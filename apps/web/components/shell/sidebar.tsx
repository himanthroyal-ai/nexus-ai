'use client';

import {
  BrainIcon,
  GaugeIcon,
  LayoutDashboardIcon,
  LibraryBigIcon,
  PanelLeftCloseIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SquarePenIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense, type Ref } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import {
  ConversationList,
  ConversationListFallback,
} from '@/components/conversations/conversation-list';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { UsageMeter } from '@/components/usage/usage-meter';
import { cn } from '@/lib/utils';
import { BrandWordmark } from './brand';
import { SIDEBAR_ID } from './constants';

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: LayoutDashboardIcon },
  { href: '/knowledge', label: 'Knowledge', icon: LibraryBigIcon },
  { href: '/memory', label: 'Memory', icon: BrainIcon },
  { href: '/usage', label: 'Usage', icon: GaugeIcon },
  { href: '/settings', label: 'Settings', icon: SettingsIcon },
] as const;

/** Only for administrators: the server refuses everyone else's token anyway. */
const ADMIN_ITEM = { href: '/admin', label: 'Admin', icon: ShieldCheckIcon } as const;

interface SidebarContentProps {
  /** Desktop only: collapses the sidebar column. The drawer has its own close button. */
  onCollapse?: () => void;
  collapseButtonRef?: Ref<HTMLButtonElement>;
  /** Drawer only: close after following a link. */
  onNavigate?: () => void;
}

export function SidebarContent({ onCollapse, collapseButtonRef, onNavigate }: SidebarContentProps) {
  const pathname = usePathname();
  const { state: auth } = useAuth();
  const isAdmin = auth.status === 'signed_in' && auth.me?.isAdmin === true;
  const items = isAdmin ? [...NAV_ITEMS, ADMIN_ITEM] : NAV_ITEMS;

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

      <div className="px-3 pt-1">
        <Button asChild className="h-9 w-full justify-start gap-2.5 px-2.5 text-[13px]">
          <Link href="/chat" onClick={onNavigate}>
            <SquarePenIcon aria-hidden="true" />
            New chat
            <kbd className="ml-auto font-mono text-[10px] opacity-70">Ctrl ⇧ O</kbd>
          </Link>
        </Button>
      </div>

      <nav aria-label="Main" className="px-3 pt-2">
        <ul className="space-y-0.5">
          {items.map(({ href, label, icon: Icon }) => {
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

      {/* The list reads the open conversation from the address, which a static page only
          knows in the browser. */}
      <Suspense fallback={<ConversationListFallback />}>
        <ConversationList onNavigate={onNavigate} />
      </Suspense>

      <div className="border-t border-sidebar-border">
        <UsageMeter />
      </div>
    </div>
  );
}
