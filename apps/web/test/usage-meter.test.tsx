// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UsageProvider, useUsage } from '@/components/usage/usage-context';
import { UsageMeter } from '@/components/usage/usage-meter';

const api = vi.hoisted(() => ({ fetchUsage: vi.fn() }));
vi.mock('@/lib/api', () => api);

/** An hour ahead, so the reset is never past: "at …", or late at night "tomorrow at …". */
const SOON = new Date(Date.now() + 3_600_000).toISOString();
const USAGE = { messages: 12, cap: 40, fullCap: 40, resetsAt: SOON };

/** Stands in for the chat screen, which loads the count again after each answer. */
function AfterAnswer() {
  const { refresh } = useUsage();
  return (
    <button type="button" onClick={refresh}>
      Answer ended
    </button>
  );
}

function showMeter() {
  render(
    <UsageProvider>
      <UsageMeter />
      <AfterAnswer />
    </UsageProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('UsageMeter', () => {
  it("shows today's answers against the cap, and loads them again after an answer", async () => {
    api.fetchUsage
      .mockResolvedValueOnce(USAGE)
      .mockResolvedValueOnce({ ...USAGE, messages: 13, cap: 20 });
    showMeter();

    expect(await screen.findByText('12 / 40')).toBeTruthy();
    expect(screen.getByText(/^Starts again (tomorrow )?at /)).toBeTruthy();
    expect(screen.queryByText(/^Usually/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Answer ended' }));

    expect(await screen.findByText('13 / 20')).toBeTruthy();
    expect(screen.getByText('Usually 40: lowered while the free models are busy.')).toBeTruthy();
    expect(api.fetchUsage).toHaveBeenCalledTimes(2);
  });

  it('says when the limit is reached, and when the count could not be loaded', async () => {
    api.fetchUsage
      .mockResolvedValueOnce({ ...USAGE, messages: 40 })
      .mockRejectedValueOnce(new Error('offline'));
    showMeter();

    expect(await screen.findByText(/^Limit reached\. Starts again/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Answer ended' }));
    // The last count stays, rather than a blank meter.
    await vi.waitFor(() => {
      expect(api.fetchUsage).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('40 / 40')).toBeTruthy();
  });

  it('explains a count that could not be loaded at all', async () => {
    api.fetchUsage.mockRejectedValue(new Error('offline'));
    showMeter();

    expect(await screen.findByText('Today’s count couldn’t be loaded.')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
  });
});
