// @vitest-environment happy-dom
import type { DailyUsage, ErrorBody } from '@nexus/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { heldText, noticeFor } from '@/components/chat/chat-screen';
import { Composer } from '@/components/chat/composer';
import { OfflineBanner } from '@/components/shell/offline-banner';
import { EmptyState, ErrorState, LoadingState, Skeleton } from '@/components/ui/states';
import { ApiError } from '@/lib/api';
import { failureDetail, failureKind, traceIdOf } from '@/lib/failure';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const body = (code: ErrorBody['code'], message: string): ErrorBody => ({
  code,
  message,
  traceId: 'trace-1',
  retryable: true,
});

/** The browser going offline or back online, as it tells the page. */
function setOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}

describe('why a request failed', () => {
  it('tells being offline, an unreachable server, a timeout and a limit apart', () => {
    const limit = new ApiError(429, body('quota_exhausted', 'Today’s limit is reached.'));
    expect(failureKind(new TypeError('Failed to fetch'), false)).toBe('offline');
    expect(failureKind(limit, false)).toBe('offline');
    expect(failureKind(new TypeError('Failed to fetch'), true)).toBe('unreachable');
    expect(failureKind(new DOMException('slow', 'TimeoutError'), true)).toBe('timeout');
    expect(failureKind(limit, true)).toBe('quota');
    expect(failureKind(new ApiError(429, body('rate_limited', 'Slow down.')), true)).toBe('quota');
    expect(failureKind(new ApiError(429, null), true)).toBe('quota');
    expect(failureKind(new ApiError(500, body('internal', 'Oops.')), true)).toBe('other');
    expect(failureKind(new Error('?'), true)).toBe('other');
  });

  it('says what to do, in the server’s words for a limit', () => {
    expect(failureDetail(new TypeError('x'), false)).toBe(
      'You’re offline. Try again once you’re connected.',
    );
    expect(failureDetail(new TypeError('x'), true)).toBe(
      'NEXUS can’t be reached. Check your connection and try again.',
    );
    expect(failureDetail(new DOMException('slow', 'TimeoutError'), true)).toBe(
      'NEXUS took too long to respond. Try again in a moment.',
    );
    expect(failureDetail(new ApiError(429, body('quota_exhausted', 'Back at 05:30.')), true)).toBe(
      'Back at 05:30.',
    );
    expect(failureDetail(new ApiError(429, null), true)).toBe(
      'A usage limit was reached. Try again later.',
    );
    expect(failureDetail(new ApiError(500, body('internal', 'Oops.')), true)).toBeNull();
  });

  it('finds the trace id only in the server’s envelope', () => {
    expect(traceIdOf(new ApiError(500, body('internal', 'Oops.')))).toBe('trace-1');
    expect(traceIdOf(new ApiError(502, null))).toBeNull();
    expect(traceIdOf(new TypeError('x'))).toBeNull();
  });
});

describe('the shared states', () => {
  it('says what is loading to screen readers, behind skeletons', () => {
    const { container } = render(
      <LoadingState label="Loading your things…">
        <Skeleton className="h-4" />
      </LoadingState>,
    );
    expect(container.firstElementChild?.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Loading your things…').className).toContain('sr-only');
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
  });

  it('shows an empty state with how to fill it', () => {
    render(<EmptyState title="Nothing yet">Add one.</EmptyState>);
    expect(screen.getByText('Nothing yet')).toBeDefined();
    expect(screen.getByText('Add one.')).toBeDefined();
  });

  it('announces a failure with why, the trace id and Try again', () => {
    const retry = vi.fn();
    render(
      <ErrorState
        title="Your things couldn’t be loaded."
        error={new ApiError(429, body('quota_exhausted', 'Back at 05:30.'))}
        onRetry={retry}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe(
      'Your things couldn’t be loaded.Back at 05:30.',
    );
    expect(screen.getByText('trace-1')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says offline while it is, and stops once back online', () => {
    render(<ErrorState title="It failed." error={new TypeError('Failed to fetch')} />);
    expect(screen.getByRole('alert').textContent).toContain('NEXUS can’t be reached');
    setOnline(false);
    expect(screen.getByRole('alert').textContent).toContain('You’re offline');
    setOnline(true);
    expect(screen.getByRole('alert').textContent).not.toContain('offline');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the offline banner', () => {
  it('appears while the browser is offline, in a live region that is always there', () => {
    render(<OfflineBanner />);
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    setOnline(false);
    expect(region.textContent).toContain('You’re offline.');
    setOnline(true);
    expect(screen.getByRole('status').textContent).toBe('');
  });
});

describe('holding a message', () => {
  const usage = (messages: number, cap = 40): DailyUsage => ({
    messages,
    cap,
    fullCap: 40,
    resetsAt: '2026-12-16T00:00:00.000Z',
  });

  it('holds it while offline, or once today’s messages are used up', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    expect(heldText({ online: true, usage: null, now })).toBeNull();
    expect(heldText({ online: true, usage: usage(39), now })).toBeNull();
    expect(heldText({ online: false, usage: usage(0), now })).toBe(
      'You’re offline. Your message waits here until you’re connected.',
    );
    render(<p>{heldText({ online: true, usage: usage(20, 20), now })}</p>);
    expect(screen.getByText(/^You’ve used today’s 20 messages\. They start again /)).toBeDefined();
    expect(screen.getByRole('link', { name: 'See your usage' }).getAttribute('href')).toBe(
      '/usage',
    );
  });

  it('keeps the message, says why, and doesn’t send it', () => {
    const send = vi.fn();
    const props = {
      value: 'Hello',
      onChange: () => undefined,
      onSend: send,
      onStop: () => undefined,
      busy: false,
      stopping: false,
      textareaRef: createRef<HTMLTextAreaElement>(),
    };
    const { rerender } = render(<Composer {...props} held="You’re offline." />);
    const box = screen.getByRole('textbox', { name: 'Message NEXUS' });
    expect(screen.getByRole('status').textContent).toBe('You’re offline.');
    expect(box.getAttribute('aria-describedby')).toBe('composer-held');
    expect(screen.getByRole('button', { name: 'Send message' }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
    expect((box as HTMLTextAreaElement).value).toBe('Hello');

    rerender(<Composer {...props} />);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(box.getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(send).toHaveBeenCalledWith('Hello');
  });
});

describe('a chat that failed to load', () => {
  it('says offline when the browser is, and keeps the server’s words and trace id', () => {
    expect(noticeFor(new TypeError('x'), false).text).toBe(
      'You’re offline. Try again once you’re connected.',
    );
    expect(noticeFor(new TypeError('x'), true).text).toBe(
      'Can’t reach NEXUS right now. Check your connection and try again.',
    );
    expect(noticeFor(new ApiError(500, body('internal', 'Oops.')), false)).toEqual({
      text: 'Oops.',
      traceId: 'trace-1',
    });
  });
});
