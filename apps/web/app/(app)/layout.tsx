import { RequireAuth } from '@/components/auth/require-auth';
import { AppShell } from '@/components/shell/app-shell';

// Signed-in app screens share the sidebar + top bar. Screens without the shell (sign-in,
// onboarding, legal pages, 404) live outside this route group.
export default function AppLayout({ children }: LayoutProps<'/'>) {
  return (
    <RequireAuth>
      <AppShell>{children}</AppShell>
    </RequireAuth>
  );
}
