import { AuthFrame } from '@/components/auth/auth-frame';

// Sign-in, the sign-in callback and onboarding: screens for people who aren't fully in yet.
export default function AuthLayout({ children }: LayoutProps<'/'>) {
  return <AuthFrame>{children}</AuthFrame>;
}
