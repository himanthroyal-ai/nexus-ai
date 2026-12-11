import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ChatRoute } from '@/components/chat/chat-screen';

export const metadata: Metadata = { title: 'Chat' };

// One static page serves every conversation: the id is in the query (?id=…), because a static
// export can't have a page per conversation.
export default function ChatPage() {
  return (
    <Suspense fallback={null}>
      <ChatRoute />
    </Suspense>
  );
}
