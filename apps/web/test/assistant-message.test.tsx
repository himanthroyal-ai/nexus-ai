// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AssistantMessage } from '@/components/chat/assistant-message';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ChatMessage } from '@/lib/chat/state';

afterEach(() => {
  cleanup();
});

const ANSWER: ChatMessage = {
  id: 'a1',
  parentId: 'u1',
  role: 'assistant',
  content: 'Hello',
  status: 'complete',
  errorCode: null,
  model: 'workers-ai:@cf/openai/gpt-oss-120b',
  provider: 'workers-ai',
  inputTokens: 10,
  outputTokens: 2,
  latencyMs: 900,
  createdAt: '2026-12-12T10:00:00.000Z',
  feedback: null,
  fallback: { from: 'groq:openai/gpt-oss-120b', reason: 'rate_limited' },
  memories: [],
  forgottenMemories: 0,
  images: [],
  citations: [],
  checks: [],
  run: null,
};

function show(message: ChatMessage, streaming = false) {
  render(
    <TooltipProvider>
      <AssistantMessage
        message={message}
        versions={[message]}
        streaming={streaming}
        busy={streaming}
        onRegenerate={() => undefined}
        onSelectVersion={() => undefined}
        onRate={() => undefined}
      />
    </TooltipProvider>,
  );
}

describe('AssistantMessage', () => {
  it('says when another model wrote the answer, and why', () => {
    show(ANSWER);
    expect(
      screen.getByText('gpt-oss-120b on Groq was busy, so the same model on Cloudflare answered.'),
    ).toBeTruthy();
    expect(screen.getByText('gpt-oss-120b · Cloudflare')).toBeTruthy();
  });

  it('says so while the answer is still being written', () => {
    show({ ...ANSWER, content: '', status: 'streaming' }, true);
    expect(screen.getByText(/so the same model on Cloudflare is answering\.$/)).toBeTruthy();
  });

  it('leaves the notice out of an answer that never came', () => {
    show({ ...ANSWER, content: '', status: 'error', errorCode: 'provider_unavailable' });
    expect(screen.queryByText(/was busy/)).toBeNull();
    expect(screen.getByText('The AI model was unavailable, so this answer failed.')).toBeTruthy();
  });
});
