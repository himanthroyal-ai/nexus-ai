'use client';

import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@/lib/utils';

export interface ChartDay {
  /** A UTC day, '2026-12-15'. */
  readonly day: string;
  /** "15 Dec", or "Today". */
  readonly label: string;
  /** In the units shown. */
  readonly value: number;
}

interface DailyChartProps {
  title: string;
  /** Oldest first; the last is today. */
  days: readonly ChartDay[];
  /** The top of the scale, at or above every value and the limit. */
  top: number;
  /** The daily limit, drawn as a dashed line; null when there is none. */
  limit: number | null;
  /** "7 messages", for the readout. */
  format: (value: number) => string;
  /** "7", for the axis and the limit's label. */
  short: (value: number) => string;
}

const percent = (value: number, top: number) => `${String((value / top) * 100)}%`;

/**
 * One measure's last days as columns, with its daily limit as a dashed line. Pointing at a
 * day, or moving through the days with the arrow keys, shows its value; the table under the
 * charts gives every value without either. One colour: there is one series.
 */
export function DailyChart({ title, days, top, limit, format, short }: DailyChartProps) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const last = days.length - 1;
  const shown = active === null ? null : (days[active] ?? null);
  const today = days[last];
  const most = days.reduce((max, day) => Math.max(max, day.value), 0);

  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const index = Math.floor(((event.clientX - box.left) / box.width) * days.length);
    setActive(Math.min(last, Math.max(0, index)));
  };

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = active ?? last;
    const to =
      event.key === 'ArrowLeft'
        ? from - 1
        : event.key === 'ArrowRight'
          ? from + 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (to === null) return;
    event.preventDefault();
    setActive(Math.min(last, Math.max(0, to)));
  };

  // The limit's name sits above its line, or below it when the line is at the top.
  const limitHigh = limit !== null && limit / top > 0.8;

  return (
    <figure aria-labelledby={`${id}-title`} className="rounded-xl border p-4">
      <figcaption>
        <p id={`${id}-title`} className="text-sm font-medium">
          {title}
        </p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {today ? `Today ${format(today.value)}` : ''}
          {most > 0 ? ` · most in a day ${format(most)}` : ''}
        </p>
      </figcaption>

      <div className="mt-3 flex gap-2">
        <div
          aria-hidden="true"
          className="flex h-28 w-9 shrink-0 flex-col justify-between text-right text-[11px] leading-none text-subtle-foreground tabular-nums"
        >
          <span>{short(top)}</span>
          <span>0</span>
        </div>
        <div className="relative h-28 flex-1">
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-border" />
          <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-border" />

          <div
            tabIndex={0}
            role="group"
            aria-label={`${title}, day by day. Use the arrow keys to read each day.`}
            onPointerMove={pick}
            onPointerLeave={() => {
              setActive(null);
            }}
            onFocus={() => {
              setActive((current) => current ?? last);
            }}
            onBlur={() => {
              setActive(null);
            }}
            onKeyDown={move}
            className="absolute inset-0 flex items-end rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50"
          >
            {days.map((day, index) => (
              <div key={day.day} className="flex h-full flex-1 items-end justify-center px-px">
                <div
                  className={cn(
                    'w-full max-w-6 rounded-t-[4px] bg-chart-bar transition-opacity',
                    active !== null && active !== index && 'opacity-50',
                  )}
                  style={{
                    height: percent(day.value, top),
                    minHeight: day.value > 0 ? 2 : 0,
                  }}
                />
              </div>
            ))}
          </div>

          {limit === null ? null : (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 border-t-[1.5px] border-dashed border-muted-foreground"
              style={{ bottom: percent(limit, top) }}
            >
              <span
                className={cn(
                  'absolute right-0 rounded-sm bg-card px-1 text-[11px] leading-4 text-muted-foreground',
                  limitHigh ? 'top-0.5' : 'bottom-0.5',
                )}
              >
                Daily limit {short(limit)}
              </span>
            </div>
          )}

          {shown === null || active === null ? null : (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-full z-10 mb-1 -translate-x-1/2 rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap shadow-sm"
              style={{
                left: `clamp(3rem, ${String(((active + 0.5) / days.length) * 100)}%, calc(100% - 3rem))`,
              }}
            >
              <span className="font-semibold text-foreground">{format(shown.value)}</span>{' '}
              <span className="text-muted-foreground">{shown.label}</span>
            </div>
          )}
        </div>
      </div>

      <div
        aria-hidden="true"
        className="mt-1.5 ml-11 flex justify-between text-[11px] text-subtle-foreground"
      >
        <span>{days[0]?.label}</span>
        <span>{today?.label}</span>
      </div>

      <p aria-live="polite" className="sr-only">
        {shown ? `${shown.label}: ${format(shown.value)}` : ''}
      </p>
    </figure>
  );
}
