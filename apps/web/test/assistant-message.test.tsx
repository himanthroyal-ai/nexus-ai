// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('keeps an interrupted answer, marked, with Retry and its trace id', () => {
    let retried = 0;
    render(
      <TooltipProvider>
        <AssistantMessage
          message={{
            ...ANSWER,
            content: 'The first half',
            status: 'cancelled',
            interrupted: true,
            traceId: 'trace-123',
          }}
          versions={[ANSWER]}
          streaming={false}
          busy={false}
          onRegenerate={() => {
            retried += 1;
          }}
          onSelectVersion={() => undefined}
          onRate={() => undefined}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText('The first half')).toBeTruthy();
    expect(
      screen.getByText('The connection was interrupted, so this answer may be incomplete.'),
    ).toBeTruthy();
    expect(screen.getByText('trace-123')).toBeTruthy();
    screen.getByRole('button', { name: 'Retry' }).click();
    expect(retried).toBe(1);
  });

  it('says an open answer it is not streaming is still being written, at first', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-12T10:02:00.000Z') });
    try {
      show({ ...ANSWER, content: '', status: 'streaming', fallback: null });
      expect(
        screen.getByText(
          'This answer is still being written. Reload the page in a moment to see it.',
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks an open answer left long after any could take as interrupted, with Retry', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-12T10:11:00.000Z') });
    try {
      let retried = 0;
      render(
        <TooltipProvider>
          <AssistantMessage
            message={{ ...ANSWER, content: 'The first', status: 'pending', fallback: null }}
            versions={[ANSWER]}
            streaming={false}
            busy={false}
            onRegenerate={() => (retried += 1)}
            onSelectVersion={() => undefined}
            onRate={() => undefined}
          />
        </TooltipProvider>,
      );
      expect(screen.getByText('The first')).toBeTruthy();
      expect(screen.getByText('This answer was interrupted before it was finished.')).toBeTruthy();
      screen.getByRole('button', { name: 'Retry' }).click();
      expect(retried).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing of the kind while this screen streams the answer', () => {
    show({ ...ANSWER, content: 'Half', status: 'streaming', fallback: null }, true);
    expect(screen.queryByText(/still being written|interrupted/)).toBeNull();
  });

  it('marks a stopped answer without asking to retry it', () => {
    show({ ...ANSWER, content: 'Half', status: 'cancelled', traceId: 'trace-9' });
    expect(screen.getByText('Stopped.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText('trace-9')).toBeNull();
  });
});
