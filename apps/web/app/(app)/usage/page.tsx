import type { Metadata } from 'next';
import { UsageScreen } from '@/components/usage/usage-screen';

export const metadata: Metadata = { title: 'Usage' };

export default function UsagePage() {
  return <UsageScreen />;
}
