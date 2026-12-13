import type { Metadata } from 'next';
import { KnowledgeScreen } from '@/components/documents/knowledge-screen';

export const metadata: Metadata = { title: 'Knowledge' };

export default function KnowledgePage() {
  return <KnowledgeScreen />;
}
