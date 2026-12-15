'use client';

import {
  BrainIcon,
  GaugeIcon,
  LayoutDashboardIcon,
  LibraryBigIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SquarePenIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense, type ReactNode, type Ref } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import {
  ConversationList,
  ConversationListFallback,
} from '@/components/conversations/conversation-list';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { UsageMeter } from '@/components/usage/usage-meter';
import { cn } from '@/lib/utils';
import { BrandMark, BrandWordmark } from './brand';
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

/** The pages in the navigation: Admin too, for administrators. */
function useNavItems() {
  const { state: auth } = useAuth();
  const isAdmin = auth.status === 'signed_in' && auth.me?.isAdmin === true;
  return isAdmin ? [...NAV_ITEMS, ADMIN_ITEM] : NAV_ITEMS;
}

const RAIL_LINK =
  'flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50 focus-visible:outline-none';

/** An icon in the rail, named for screen readers and in a tooltip. */
function RailTip({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

interface SidebarRailProps {
  /** From 1280 px, where the rail is the collapsed column: back to the full column. */
  onExpand: () => void;
  expandButtonRef?: Ref<HTMLButtonElement>;
  /** From 768 to 1279 px, where the rail is all there is: the full sidebar, as a drawer. */
  onOpenDrawer: () => void;
  drawerOpen: boolean;
}

/**
 * The sidebar as a 64 px rail (UI_DESIGN, breakpoints): from 768 to 1279 px, and from 1280 px
 * once collapsed. Icons only, each named; the chats and the usage meter are in the full
 * sidebar, which the rail's first button opens.
 */
export function SidebarRail({
  onExpand,
  expandButtonRef,
  onOpenDrawer,
  drawerOpen,
}: SidebarRailProps) {
  const pathname = usePathname();
  const items = useNavItems();
  return (
    <div className="flex h-full flex-col items-center gap-1 py-3">
      <Link
        href="/"
        className="mb-2 rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50"
      >
        <BrandMark />
        <span className="sr-only">NEXUS AI, home</span>
      </Link>
      {/* One button, two jobs: which one shows depends on the width. */}
      <RailTip label="Expand sidebar (Ctrl B)">
        <Button
          ref={expandButtonRef}
          variant="ghost"
          size="icon"
          className="hidden xl:inline-flex"
          aria-label="Expand sidebar"
          aria-controls={SIDEBAR_ID}
          onClick={onExpand}
        >
          <PanelLeftOpenIcon aria-hidden="true" />
        </Button>
      </RailTip>
      <RailTip label="Open navigation (Ctrl B)">
        <Button
          variant="ghost"
          size="icon"
          className="xl:hidden"
          aria-label="Open navigation"
          aria-haspopup="dialog"
          aria-expanded={drawerOpen}
          onClick={onOpenDrawer}
        >
          <PanelLeftOpenIcon aria-hidden="true" />
        </Button>
      </RailTip>
      <RailTip label="New chat (Ctrl ⇧ O)">
        <Button asChild size="icon" className="my-1">
          <Link href="/chat" aria-label="New chat">
            <SquarePenIcon aria-hidden="true" />
          </Link>
        </Button>
      </RailTip>
      <nav aria-label="Main">
        <ul className="flex flex-col items-center gap-1">
          {items.map(({ href, label, icon: Icon }) => {
            const active = pathname === href;
            return (
              <li key={href}>
                <RailTip label={label}>
                  <Link
                    href={href}
                    aria-label={label}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      RAIL_LINK,
                      active && 'bg-sidebar-accent text-sidebar-accent-foreground',
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </Link>
                </RailTip>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

export function SidebarContent({ onCollapse, collapseButtonRef, onNavigate }: SidebarContentProps) {
  const pathname = usePathname();
  const items = useNavItems();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 items-center justify-between gap-2 px-4">
        <Link
          href="/"
          onClick={onNavigate}
          className="rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50"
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
            <kbd className="ml-auto font-mono text-[10px]">Ctrl ⇧ O</kbd>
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
                    'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none dark:focus-visible:ring-ring/50',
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
