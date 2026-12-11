import { LegalFrame } from '@/components/legal/legal-document';

// Terms of Use and Privacy Notice: readable without signing in.
export default function LegalLayout({ children }: LayoutProps<'/'>) {
  return <LegalFrame>{children}</LegalFrame>;
}
