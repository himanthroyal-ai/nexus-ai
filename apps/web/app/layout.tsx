import type { Metadata, Viewport } from 'next';
import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import { AuthProvider } from '@/components/auth/auth-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DEFAULT_THEME, THEME_INIT_SCRIPT } from '@/lib/theme';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'NEXUS AI', template: '%s · NEXUS AI' },
  description:
    'A multi-model AI assistant with memory, document understanding and cited web research.',
  applicationName: 'NEXUS AI',
  // Pre-release: keep search engines out until the public launch (Phase 11).
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: 'dark light',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0a0a0b' },
    { media: '(prefers-color-scheme: light)', color: '#f7f7f5' },
  ],
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en"
      // The inline script below swaps this class for the stored theme before first paint.
      className={`${DEFAULT_THEME} ${GeistSans.variable} ${GeistMono.variable} antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh">
        <AuthProvider>
          <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
