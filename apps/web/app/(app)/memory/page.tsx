import type { Metadata } from 'next';
import { Suspense } from 'react';
import { MemoryRoute } from '@/components/memory/memory-screen';

export const metadata: Metadata = { title: 'Memory' };

export default function MemoryPage() {
  return (
    <Suspense fallback={null}>
      <MemoryRoute />
    </Suspense>
  );
}
