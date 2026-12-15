import type { Metadata } from 'next';
import { Suspense } from 'react';
import { KnowledgeRoute } from '@/components/documents/knowledge-screen';

export const metadata: Metadata = { title: 'Knowledge' };

export default function KnowledgePage() {
  return (
    <Suspense fallback={null}>
      <KnowledgeRoute />
    </Suspense>
  );
}
