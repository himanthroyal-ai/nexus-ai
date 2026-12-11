import { AppShell } from '@/components/shell/app-shell';

// Signed-in app screens share the sidebar + top bar. Screens without the shell (404 now,
// sign-in in Phase 2) live outside this route group.
export default function AppLayout({ children }: LayoutProps<'/'>) {
  return <AppShell>{children}</AppShell>;
}
