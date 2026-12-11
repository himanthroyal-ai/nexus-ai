import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OnboardingPanel, OnboardingSkeleton } from '@/components/auth/onboarding-panel';

export const metadata: Metadata = { title: 'Set up your account' };

export default function OnboardingPage() {
  // The panel reads ?next=, which only exists in the browser.
  return (
    <Suspense fallback={<OnboardingSkeleton />}>
      <OnboardingPanel />
    </Suspense>
  );
}
