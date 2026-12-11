// @vitest-environment happy-dom
import type { HealthResponse } from '@nexus/shared';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHealthCheck } from '@/hooks/use-health-check';
import type * as Api from '@/lib/api';
import { ApiError, fetchHealth } from '@/lib/api';

// Only the network call is replaced; ApiError and the rest stay real.
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  fetchHealth: vi.fn(),
}));

const mockedFetchHealth = vi.mocked(fetchHealth);

interface PendingCheck {
  resolve: (value: HealthResponse) => void;
  reject: (reason: unknown) => void;
  signal: AbortSignal | undefined;
}

const healthy = (version = '1.0.0'): HealthResponse => ({
  status: 'ok',
  service: 'nexus-api',
  version,
  environment: 'test',
  time: '2026-12-11T10:00:00.000Z',
});

const maintenance = new ApiError(503, {
  code: 'provider_unavailable',
  message: 'Maintenance in progress',
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  retryable: true,
});

/** Renders the hook; every check it starts waits until the test settles it by hand. */
function renderHealthCheck() {
  const checks: PendingCheck[] = [];
  mockedFetchHealth.mockImplementation(
    (options) =>
      new Promise<HealthResponse>((resolve, reject) => {
        checks.push({ resolve, reject, signal: options?.signal });
      }),
  );
  return { ...renderHook(() => useHealthCheck()), checks };
}

/** Settles a pending check and lets React apply the resulting update. */
async function settle(check: PendingCheck | undefined, outcome: HealthResponse | Error) {
  await act(async () => {
    if (outcome instanceof Error) check!.reject(outcome);
    else check!.resolve(outcome);
    await Promise.resolve();
  });
}

let now = Date.parse('2026-12-11T10:00:00.000Z');

function showTab(visibility: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visibility);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

beforeEach(() => {
  mockedFetchHealth.mockReset();
  now = Date.parse('2026-12-11T10:00:00.000Z');
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
});

describe('useHealthCheck', () => {
  it('checks once on mount and reports the response with its latency', async () => {
    const { result, checks } = renderHealthCheck();
    expect(result.current).toMatchObject({ status: 'checking', data: null, error: null });
    expect(checks).toHaveLength(1);

    await settle(checks[0], healthy());

    expect(result.current).toMatchObject({ status: 'operational', data: healthy(), error: null });
    expect(result.current.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.current.checkedAt).toBeInstanceOf(Date);
  });

  it('shows the re-check, then keeps the last good response when it fails', async () => {
    const { result, checks } = renderHealthCheck();
    await settle(checks[0], healthy('1.0.0'));

    act(() => {
      result.current.recheck();
    });
    expect(result.current).toMatchObject({ status: 'checking', data: healthy('1.0.0') });

    await settle(checks[1], maintenance);
    expect(result.current).toMatchObject({
      status: 'unreachable',
      data: healthy('1.0.0'),
      latencyMs: null,
      error: 'Maintenance in progress',
    });
  });

  it('cancels a check that a newer one replaces and ignores its outcome', async () => {
    const { result, checks } = renderHealthCheck();
    act(() => {
      result.current.recheck();
    });
    expect(checks).toHaveLength(2);
    expect(checks[0]!.signal?.aborted).toBe(true);
    expect(checks[1]!.signal?.aborted).toBe(false);

    // The cancelled request fails with an AbortError; that must not show as an outage.
    await settle(checks[0], new DOMException('The operation was aborted.', 'AbortError'));
    expect(result.current).toMatchObject({ status: 'checking', error: null });

    await settle(checks[1], healthy('2.0.0'));
    expect(result.current).toMatchObject({ status: 'operational', data: healthy('2.0.0') });
  });

  it('keeps the newest answer when a replaced check answers late', async () => {
    const { result, checks } = renderHealthCheck();
    act(() => {
      result.current.recheck();
    });

    await settle(checks[1], healthy('2.0.0'));
    await settle(checks[0], healthy('1.0.0'));

    expect(result.current).toMatchObject({ status: 'operational', data: healthy('2.0.0') });
  });

  it('checks again when the tab is shown after a minute or more, never sooner', async () => {
    const { checks } = renderHealthCheck();
    await settle(checks[0], healthy());

    now += 59_000;
    showTab('visible');
    expect(checks).toHaveLength(1);

    now += 1_000;
    showTab('hidden');
    expect(checks).toHaveLength(1);

    showTab('visible');
    expect(checks).toHaveLength(2);
  });

  it('checks again as soon as the browser is back online', async () => {
    const { result, checks } = renderHealthCheck();
    await settle(checks[0], new TypeError('Failed to fetch'));
    expect(result.current.status).toBe('unreachable');

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(checks).toHaveLength(2);

    await settle(checks[1], healthy());
    expect(result.current).toMatchObject({ status: 'operational', error: null });
  });

  it('cancels the check in flight and stops listening when unmounted', () => {
    const { checks, unmount } = renderHealthCheck();
    unmount();
    expect(checks[0]!.signal?.aborted).toBe(true);

    now += 120_000;
    window.dispatchEvent(new Event('online'));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(checks).toHaveLength(1);
  });
});
