'use client';

import type { UsageHistory } from '@nexus/shared';
import { GaugeIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fetchUsageHistory } from '@/lib/api';
import {
  dayLabel,
  METRICS,
  resetText,
  scaleTop,
  todayMeters,
  type TodayMeter,
} from '@/lib/usage-history';
import { cn } from '@/lib/utils';
import { DailyChart, type ChartDay } from './daily-chart';

type Load =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; history: UsageHistory; at: Date };

const METER_FILL: Record<TodayMeter['state'], string> = {
  ok: 'bg-chart-bar',
  near: 'bg-warning',
  reached: 'bg-destructive',
};

/** Today's use against each daily limit: a name, a bar and a figure per row. */
function TodayList({ meters }: { meters: TodayMeter[] }) {
  return (
    <ul className="divide-y">
      {meters.map((meter) => (
        <li
          key={meter.key}
          className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 py-2.5 sm:grid-cols-[9rem_1fr_auto]"
        >
          <span className="text-sm">{meter.label}</span>
          <span className="order-last col-span-2 sm:order-none sm:col-span-1">
            <span
              role="meter"
              aria-label={meter.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(meter.fraction * 100)}
              aria-valuetext={meter.note ? `${meter.figure}, ${meter.note}` : meter.figure}
              className="block h-2 overflow-hidden rounded-full bg-surface-3"
            >
              <span
                className={cn('block h-full rounded-full', METER_FILL[meter.state])}
                style={{ width: `${String(Math.round(meter.fraction * 100))}%` }}
              />
            </span>
          </span>
          <span className="text-right text-sm tabular-nums">
            {meter.figure}
            {meter.note ? (
              <span className="ml-2 text-xs font-medium text-muted-foreground">{meter.note}</span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Every day's numbers: the charts' values without pointing at them. */
function UsageTable({ history }: { history: UsageHistory }) {
  return (
    <details className="group rounded-xl border">
      <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        Show every day as a table
      </summary>
      {/* Focusable, so the keyboard can scroll it sideways on a small screen. */}
      <div
        tabIndex={0}
        role="region"
        aria-label="Every day's use"
        className="overflow-x-auto rounded-b-xl px-4 pb-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <table className="w-full text-sm tabular-nums">
          <caption className="sr-only">Your use each day, newest first</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th scope="col" className="py-2 pr-4 font-medium">
                Day (UTC)
              </th>
              {METRICS.map((metric) => (
                <th key={metric.key} scope="col" className="py-2 pr-4 text-right font-medium">
                  {metric.key === 'speechSeconds' ? 'Voice (min)' : metric.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {history.days.toReversed().map((day) => (
              <tr key={day.day} className="border-b last:border-0">
                <th scope="row" className="py-1.5 pr-4 text-left font-normal">
                  {day.day === history.today ? 'Today' : dayLabel(day.day)}
                </th>
                {METRICS.map((metric) => (
                  <td key={metric.key} className="py-1.5 pr-4 text-right">
                    {metric.short(metric.shown(day[metric.key]))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The Usage page: today against the daily limits, then the last 30 days. */
export function UsageScreen() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchUsageHistory({ signal: controller.signal }).then(
      (history) => {
        setLoad({ status: 'ready', history, at: new Date() });
      },
      () => {
        if (!controller.signal.aborted) setLoad({ status: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  let body;
  if (load.status === 'loading') {
    body = (
      <div className="mt-6 space-y-3" aria-busy="true">
        <p className="sr-only">Loading your usage…</p>
        <div className="h-48 animate-pulse rounded-xl bg-surface-2" />
        <div className="h-64 animate-pulse rounded-xl bg-surface-2" />
      </div>
    );
  } else if (load.status === 'failed') {
    body = (
      <div className="mt-6 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
        <p role="alert">Your usage couldn’t be loaded.</p>
        <Button
          variant="outline"
          className="mt-3"
          onClick={() => {
            setLoad({ status: 'loading' });
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else {
    const { history, at } = load;
    const meters = todayMeters(history);
    body = (
      <>
        <section aria-labelledby="usage-today" className="mt-6">
          <h2 id="usage-today" className="text-base font-semibold">
            Today
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{resetText(history, at)}</p>
          <div className="mt-3 rounded-xl border px-4 py-1">
            <TodayList meters={meters} />
          </div>
          {history.limits.messages < history.limits.messagesFull ? (
            <p className="mt-2 text-[13px] text-muted-foreground">
              Messages are usually {history.limits.messagesFull} a day: today’s limit is lower while
              the free models are busy.
            </p>
          ) : null}
        </section>

        <section aria-labelledby="usage-days" className="mt-8">
          <h2 id="usage-days" className="text-base font-semibold">
            The last {history.days.length} days
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Point at a day, or tab to a chart and use the arrow keys, to see its numbers.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {METRICS.map((metric) => {
              const days: ChartDay[] = history.days.map((day) => ({
                day: day.day,
                label: day.day === history.today ? 'Today' : dayLabel(day.day),
                value: metric.shown(day[metric.key]),
              }));
              const limit = metric.limit(history.limits);
              return (
                <DailyChart
                  key={metric.key}
                  title={metric.label}
                  days={days}
                  top={scaleTop(
                    days.map((day) => day.value),
                    limit,
                  )}
                  limit={limit}
                  format={(value) => metric.format(value)}
                  short={(value) => metric.short(value)}
                />
              );
            })}
          </div>
          <div className="mt-3">
            <UsageTable history={history} />
          </div>
        </section>
      </>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <GaugeIcon aria-hidden="true" className="size-5 text-accent-text" />
        Usage
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        What you’ve used, against the free daily limits. Each day runs from midnight to midnight
        UTC. There is nothing to buy: the limits share the free plans fairly.
      </p>
      {body}
    </div>
  );
}
