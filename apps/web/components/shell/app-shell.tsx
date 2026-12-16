'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { ConversationsProvider } from '@/components/conversations/conversations-provider';
import { DocumentsProvider } from '@/components/documents/documents-provider';
import { ProjectsProvider } from '@/components/projects/projects-provider';
import { HealthProvider } from '@/components/status/health-context';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { UsageProvider } from '@/components/usage/usage-context';
import { cn } from '@/lib/utils';
import { CommandPalette } from './command-palette';
import { SIDEBAR_ID } from './constants';
import { ShortcutsDialog } from './shortcuts-dialog';
import { useReturnFocus } from './command-palette';
import { OfflineBanner } from './offline-banner';
import { SidebarContent, SidebarRail } from './sidebar';
import { TopBar } from './top-bar';

/**
 * Tailwind's `xl`: the full sidebar column from here up (UI_DESIGN, breakpoints). From `md`
 * (768 px) to here it is a 64 px rail, and below `md` a drawer; both open the full sidebar as
 * the drawer.
 */
const WIDE_QUERY = '(min-width: 80rem)';

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea, select'))
  );
}

/**
 * Whether a dialog other than the search palette is open: shortcuts then wait for it. One still
 * fading out after closing doesn't count.
 */
function otherDialogOpen(): boolean {
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"]:not([data-palette]), ' +
        '[role="alertdialog"][data-state="open"]',
    ) !== null
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const collapseButtonRef = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  // The drawer opens from a button: focus goes back to it on closing.
  const drawerFocus = useReturnFocus();

  // Collapsing hides the control that has focus, so move focus to its counterpart.
  const setDesktopCollapsed = useCallback((next: boolean) => {
    const focusWasInSidebar = sidebarRef.current?.contains(document.activeElement) ?? false;
    const focusWasOnExpand = document.activeElement === expandButtonRef.current;
    flushSync(() => {
      setCollapsed(next);
    });
    if (next && focusWasInSidebar) expandButtonRef.current?.focus();
    if (!next && focusWasOnExpand) collapseButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    const wide = window.matchMedia(WIDE_QUERY);

    // Ctrl/⌘ + K opens and closes the search palette, even while typing. "?" lists the shortcuts,
    // except while typing. Ctrl/⌘ + B toggles the sidebar, except while typing.
    // Ctrl/⌘ + Shift + O starts a new chat.
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (event.key.toLowerCase() === 'k' && mod && !event.shiftKey && !event.altKey) {
        if (otherDialogOpen()) return;
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (event.key === '?' && !mod && !event.altKey) {
        if (isEditable(event.target) || otherDialogOpen()) return;
        event.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen(true);
        return;
      }
      if (
        event.key.toLowerCase() === 'o' &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        router.push('/chat');
        return;
      }
      if (event.key.toLowerCase() !== 'b' || !(event.ctrlKey || event.metaKey)) return;
      if (event.altKey || event.shiftKey || isEditable(event.target)) return;
      event.preventDefault();
      if (wide.matches) {
        setDesktopCollapsed(!sidebarRef.current?.dataset.collapsed);
      } else {
        setDrawerOpen((open) => !open);
      }
    };
    // A drawer left open while the window grows would leave its overlay over the desktop layout.
    const onBreakpoint = (event: MediaQueryListEvent) => {
      if (event.matches) setDrawerOpen(false);
    };

    window.addEventListener('keydown', onKeyDown);
    wide.addEventListener('change', onBreakpoint);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      wide.removeEventListener('change', onBreakpoint);
    };
  }, [setDesktopCollapsed, router]);

  return (
    <HealthProvider>
      <ProjectsProvider>
        <ConversationsProvider>
          <DocumentsProvider>
            <UsageProvider>
              <a
                href="#main"
                className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
              >
                Skip to content
              </a>

              {/*
                Positioned, so nothing positioned inside (such as the screen-reader-only labels
                of messages scrolled out of view) can reach past the window and make the page
                itself scroll: only the areas inside scroll.
              */}
              <div className="relative flex h-dvh overflow-hidden">
                <aside
                  id={SIDEBAR_ID}
                  ref={sidebarRef}
                  aria-label="Sidebar"
                  data-collapsed={collapsed ? 'true' : undefined}
                  className={cn(
                    'hidden w-16 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex',
                    !collapsed && 'xl:w-64',
                  )}
                >
                  {collapsed ? null : (
                    <div className="hidden h-full min-h-0 flex-col xl:flex">
                      <SidebarContent
                        collapseButtonRef={collapseButtonRef}
                        onCollapse={() => {
                          setDesktopCollapsed(true);
                        }}
                      />
                    </div>
                  )}
                  <div className={cn('h-full', !collapsed && 'xl:hidden')}>
                    <SidebarRail
                      expandButtonRef={expandButtonRef}
                      onExpand={() => {
                        setDesktopCollapsed(false);
                      }}
                      drawerOpen={drawerOpen}
                      onOpenDrawer={() => {
                        setDrawerOpen(true);
                      }}
                    />
                  </div>
                </aside>

                <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
                  <SheetContent
                    side="left"
                    className="w-72 max-w-[85vw] gap-0 bg-sidebar p-0 text-sidebar-foreground xl:hidden"
                    {...drawerFocus}
                  >
                    <SheetTitle className="sr-only">Navigation</SheetTitle>
                    <SheetDescription className="sr-only">
                      Pages and conversations in NEXUS AI.
                    </SheetDescription>
                    <SidebarContent
                      onNavigate={() => {
                        setDrawerOpen(false);
                      }}
                    />
                  </SheetContent>
                </Sheet>

                <div className="flex min-w-0 flex-1 flex-col">
                  <TopBar
                    sidebarCollapsed={collapsed}
                    drawerOpen={drawerOpen}
                    onOpenDrawer={() => {
                      setDrawerOpen(true);
                    }}
                    onOpenSearch={() => {
                      setPaletteOpen(true);
                    }}
                  />
                  <OfflineBanner />
                  <main
                    id="main"
                    tabIndex={-1}
                    className="relative flex-1 overflow-y-auto focus:outline-none"
                  >
                    {children}
                  </main>
                </div>
              </div>

              <CommandPalette
                open={paletteOpen}
                onOpenChange={setPaletteOpen}
                onShowShortcuts={() => {
                  setShortcutsOpen(true);
                }}
              />
              <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
            </UsageProvider>
          </DocumentsProvider>
        </ConversationsProvider>
      </ProjectsProvider>
    </HealthProvider>
  );
}
