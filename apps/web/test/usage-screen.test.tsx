// @vitest-environment happy-dom
import type { UsageDay, UsageHistory } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyChart, type ChartDay } from '@/components/usage/daily-chart';
import { UsageScreen } from '@/components/usage/usage-screen';
import type * as ApiModule from '@/lib/api';

const api = vi.hoisted(() => ({ fetchUsageHistory: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));

/** 30 UTC days ending today, oldest first, with a few days of use. */
function makeHistory(limits: Partial<UsageHistory['limits']> = {}): UsageHistory {
  const today = new Date();
  const days: UsageDay[] = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(today.getTime() - (29 - index) * 86_400_000);
    return {
      day: date.toISOString().slice(0, 10),
      messages: index === 29 ? 33 : index === 0 ? 5 : 0,
      tokens: index === 29 ? 12_345 : 0,
      webSearches: index === 28 ? 4 : 0,
      speechSeconds: index === 29 ? 95 : 0,
      pictures: index === 29 ? 40 : 0,
    };
  });
  return {
    today: days[29]?.day ?? '',
    resetsAt: new Date(today.getTime() + 3_600_000).toISOString(),
    days,
    limits: {
      messages: 40,
      messagesFull: 40,
      webSearches: 20,
      speechSeconds: 900,
      pictures: 40,
      ...limits,
    },
  };
}

beforeEach(() => {
  api.fetchUsageHistory.mockResolvedValue(makeHistory());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('UsageScreen', () => {
  it("shows today's use against each limit, with a meter per limit", async () => {
    render(<UsageScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'Usage' })).toBeDefined();
    expect(screen.getByText('Loading your usage…')).toBeDefined();

    const today = await screen.findByRole('region', { name: 'Today' });
    expect(within(today).getByText(/^The daily limits start again /)).toBeDefined();
    const meters = within(today).getAllByRole('meter');
    expect(meters.map((meter) => meter.getAttribute('aria-label'))).toEqual([
      'Messages',
      'Web searches',
      'Voice',
      'Pictures',
    ]);
    const [messages, searches, voice, pictures] = meters;
    expect(messages?.getAttribute('aria-valuenow')).toBe('83');
    expect(messages?.getAttribute('aria-valuetext')).toBe('33 of 40, Nearly used up');
    expect(searches?.getAttribute('aria-valuetext')).toBe('0 of 20');
    expect(voice?.getAttribute('aria-valuetext')).toBe('1.6 of 15 min');
    expect(pictures?.getAttribute('aria-valuetext')).toBe('40 of 40, Limit reached');
    expect(within(today).getByText('Limit reached')).toBeDefined();
    expect(within(today).getByText('Nearly used up')).toBeDefined();
    expect(within(today).queryByText(/limit is lower/)).toBeNull();
    expect(api.fetchUsageHistory).toHaveBeenCalledTimes(1);
  });

  it("says so when today's message limit is lower than usual", async () => {
    api.fetchUsageHistory.mockResolvedValue(makeHistory({ messages: 35 }));
    render(<UsageScreen />);
    const today = await screen.findByRole('region', { name: 'Today' });
    expect(
      within(today).getByRole('meter', { name: 'Messages' }).getAttribute('aria-valuetext'),
    ).toBe('33 of 35, Nearly used up');
    expect(
      within(today).getByText(
        'Messages are usually 40 a day: today’s limit is lower while the free models are busy.',
      ),
    ).toBeDefined();
  });

  it('draws a chart for each measure, with the usual limit as a line', async () => {
    render(<UsageScreen />);
    const days = await screen.findByRole('region', { name: 'The last 30 days' });
    const charts = within(days).getAllByRole('figure');
    expect(charts.map((chart) => chart.querySelector('figcaption p')?.textContent)).toEqual([
      'Messages',
      'Tokens',
      'Web searches',
      'Voice',
      'Pictures',
    ]);
    const [messages, tokens, searches, voice] = charts;
    expect(voice?.textContent).toContain('Today 1.6 min');
    expect(voice?.textContent).toContain('Daily limit 15');
    expect(messages?.textContent).toContain('Today 33 messages · most in a day 33 messages');
    expect(messages?.textContent).toContain('Daily limit 40');
    expect(tokens?.textContent).not.toContain('Daily limit');
    expect(tokens?.textContent).toContain('15K');
    expect(searches?.textContent).toContain('Today 0 searches · most in a day 4 searches');
  });

  it('gives every day as a table, newest first', async () => {
    render(<UsageScreen />);
    const table = await screen.findByRole('table', { name: 'Your use each day, newest first' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(31);
    const cells = (index: number) => {
      const row = rows[index];
      if (!row) throw new Error(`no row ${String(index)}`);
      return [
        ...within(row).queryAllByRole('columnheader'),
        ...within(row).queryAllByRole('rowheader'),
        ...within(row).queryAllByRole('cell'),
      ].map((cell) => cell.textContent);
    };
    expect(cells(0)).toEqual([
      'Day (UTC)',
      'Messages',
      'Tokens',
      'Web searches',
      'Voice (min)',
      'Pictures',
    ]);
    expect(cells(1)).toEqual(['Today', '33', '12.3K', '0', '1.6', '40']);
    expect(cells(2).slice(1)).toEqual(['0', '0', '4', '0', '0']);
    expect(cells(30).slice(1)).toEqual(['5', '0', '0', '0', '0']);
    expect(cells(30)[0]).toMatch(/^\d{1,2} \w{3}$|^\w{3} \d{1,2}$/);
  });

  it('offers to try again when the usage could not be loaded', async () => {
    api.fetchUsageHistory.mockRejectedValueOnce(new Error('offline'));
    render(<UsageScreen />);
    expect((await screen.findByRole('alert')).textContent).toBe('Your usage couldn’t be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Loading your usage…')).toBeDefined();
    expect(await screen.findByRole('region', { name: 'Today' })).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.fetchUsageHistory).toHaveBeenCalledTimes(2);
  });

  it('stops loading when the page is left', () => {
    api.fetchUsageHistory.mockReturnValue(new Promise(() => undefined));
    const { unmount } = render(<UsageScreen />);
    const [[options]] = api.fetchUsageHistory.mock.calls as [[{ signal: AbortSignal }]];
    expect(options.signal.aborted).toBe(false);
    unmount();
    expect(options.signal.aborted).toBe(true);
  });
});

const DAYS: ChartDay[] = [
  { day: '2026-12-13', label: '13 Dec', value: 2 },
  { day: '2026-12-14', label: '14 Dec', value: 0 },
  { day: '2026-12-15', label: 'Today', value: 7 },
];

function showChart(limit: number | null = 10) {
  render(
    <DailyChart
      title="Messages"
      days={DAYS}
      top={10}
      limit={limit}
      format={(value) => `${String(value)} messages`}
      short={(value) => String(value)}
    />,
  );
  return screen.getByRole('group', { name: /^Messages, day by day/ });
}

const readout = () => document.querySelector('[aria-live="polite"]')?.textContent;

describe('DailyChart', () => {
  it('reads each day with the arrow keys, Home and End, from today', () => {
    const group = showChart();
    expect(readout()).toBe('');
    fireEvent.focus(group);
    expect(readout()).toBe('Today: 7 messages');
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    expect(readout()).toBe('14 Dec: 0 messages');
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    expect(readout()).toBe('13 Dec: 2 messages');
    fireEvent.keyDown(group, { key: 'End' });
    expect(readout()).toBe('Today: 7 messages');
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(readout()).toBe('Today: 7 messages');
    fireEvent.keyDown(group, { key: 'Home' });
    expect(readout()).toBe('13 Dec: 2 messages');
    fireEvent.blur(group);
    expect(readout()).toBe('');
  });

  it('starts from today when a key comes before the chart is focused', () => {
    const group = showChart();
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    expect(readout()).toBe('14 Dec: 0 messages');
  });

  it('keeps the day pointed at when the chart is then focused', () => {
    const group = showChart();
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 300,
    } as DOMRect);
    fireEvent.pointerMove(group, { clientX: 10 });
    fireEvent.focus(group);
    expect(readout()).toBe('13 Dec: 2 messages');
  });

  it('leaves other keys to the page', () => {
    const group = showChart();
    fireEvent.focus(group);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    group.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    const left = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    });
    group.dispatchEvent(left);
    expect(left.defaultPrevented).toBe(true);
  });

  it('shows the day under the pointer in a tooltip, and dims the others', () => {
    const group = showChart();
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      width: 300,
    } as DOMRect);
    fireEvent.pointerMove(group, { clientX: 150 });
    expect(readout()).toBe('13 Dec: 2 messages');
    fireEvent.pointerMove(group, { clientX: 399 });
    expect(readout()).toBe('Today: 7 messages');
    fireEvent.pointerMove(group, { clientX: 520 });
    expect(readout()).toBe('Today: 7 messages');
    fireEvent.pointerMove(group, { clientX: 20 });
    expect(readout()).toBe('13 Dec: 2 messages');
    const bars = group.querySelectorAll(':scope > div > div');
    expect([...bars].map((bar) => bar.className.includes('opacity-50'))).toEqual([
      false,
      true,
      true,
    ]);
    const tip = document.querySelector('.bg-popover');
    expect(tip?.textContent).toBe('2 messages 13 Dec');
    fireEvent.pointerLeave(group);
    expect(readout()).toBe('');
    expect(document.querySelector('.bg-popover')).toBeNull();
  });

  it('draws each day as a column against the top of the scale', () => {
    const group = showChart();
    const bars = [...group.querySelectorAll<HTMLElement>(':scope > div > div')];
    expect(bars.map((bar) => bar.style.height)).toEqual(['20%', '0%', '70%']);
    expect(bars.map((bar) => bar.style.minHeight)).toEqual(['2px', '0', '2px']);
    // Nothing is dimmed until a day is picked.
    expect(bars.filter((bar) => bar.className.includes('opacity-50'))).toEqual([]);
  });

  it('draws the limit as a line with its number, or no line without a limit', () => {
    showChart(4);
    const line = screen.getByText('Daily limit 4').parentElement;
    expect(line?.style.bottom).toBe('40%');
    cleanup();
    showChart(null);
    expect(screen.queryByText(/Daily limit/)).toBeNull();
  });

  it('gives no most-in-a-day for days without use', () => {
    render(
      <DailyChart
        title="Pictures"
        days={DAYS.map((day) => ({ ...day, value: 0 }))}
        top={1}
        limit={null}
        format={(value) => `${String(value)} pictures`}
        short={(value) => String(value)}
      />,
    );
    expect(screen.getByRole('figure').querySelector('figcaption')?.textContent).toBe(
      'PicturesToday 0 pictures',
    );
  });

  it('labels the first and last day under the columns', () => {
    showChart();
    const figure = screen.getByRole('figure');
    expect(figure.textContent).toContain('13 DecToday');
    expect(figure.textContent).toContain('Today 7 messages · most in a day 7 messages');
  });
});
