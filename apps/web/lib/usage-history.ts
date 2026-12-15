import type { UsageHistory } from '@nexus/shared';
import { whenText, type TimeOptions } from './time';

/** The Usage page's measures: what each is called, how it is written, and its daily limit. */
export type MetricKey = 'messages' | 'tokens' | 'webSearches' | 'speechSeconds' | 'pictures';

/**
 * Values are in the units shown: minutes for voice, which the server counts in seconds. So a
 * chart's scale is in round minutes.
 */
export interface Metric {
  readonly key: MetricKey;
  /** "Messages", as a heading. */
  readonly label: string;
  /** The value shown for a stored amount: seconds become minutes. */
  readonly shown: (stored: number) => number;
  /** A value written out: "7 messages", "1.5 min". */
  readonly format: (value: number, locale?: string) => string;
  /** A value on an axis or in a table cell: "7", "1.5". */
  readonly short: (value: number, locale?: string) => string;
  /** The usual daily limit, for the chart's line; null when there is none. */
  readonly limit: (limits: UsageHistory['limits']) => number | null;
}

const count = (value: number, locale?: string) => value.toLocaleString(locale);
const compact = (value: number, locale?: string) =>
  new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const minutes = (value: number, locale?: string) =>
  value.toLocaleString(locale, { maximumFractionDigits: 1 });
const same = (stored: number) => stored;
const plural = (value: number, one: string, many: string, locale?: string) =>
  `${count(value, locale)} ${value === 1 ? one : many}`;

export const METRICS: readonly Metric[] = [
  {
    key: 'messages',
    shown: same,
    label: 'Messages',
    format: (value, locale) => plural(value, 'message', 'messages', locale),
    short: count,
    limit: (limits) => limits.messagesFull,
  },
  {
    key: 'tokens',
    shown: same,
    label: 'Tokens',
    format: (value, locale) => plural(value, 'token', 'tokens', locale),
    short: compact,
    limit: () => null,
  },
  {
    key: 'webSearches',
    shown: same,
    label: 'Web searches',
    format: (value, locale) => plural(value, 'search', 'searches', locale),
    short: count,
    limit: (limits) => limits.webSearches,
  },
  {
    key: 'speechSeconds',
    label: 'Voice',
    // To a tenth of a minute: 95 s → 1.6.
    shown: (seconds) => Math.round(seconds / 6) / 10,
    format: (value, locale) => `${minutes(value, locale)} min`,
    short: minutes,
    limit: (limits) => limits.speechSeconds / 60,
  },
  {
    key: 'pictures',
    shown: same,
    label: 'Pictures',
    format: (value, locale) => plural(value, 'picture', 'pictures', locale),
    short: count,
    limit: (limits) => limits.pictures,
  },
];

export type MeterState = 'ok' | 'near' | 'reached';

export interface TodayMeter {
  readonly key: MetricKey;
  readonly label: string;
  /** "7 of 40", "1.6 of 15 min". */
  readonly figure: string;
  /** How full the bar is, from 0 to 1. */
  readonly fraction: number;
  /** Near: 80% used. Said in words too, never by colour alone. */
  readonly state: MeterState;
  /** "Limit reached", "Nearly used up", or null. */
  readonly note: string | null;
}

/** Today's use against each daily limit: today's own limit for messages, which can be lower. */
export function todayMeters(history: UsageHistory, locale?: string): TodayMeter[] {
  const today = history.days.at(-1);
  if (!today) return [];
  return METRICS.flatMap((metric) => {
    // Messages: today's own cap, which can be lower than the usual one.
    const limit =
      metric.key === 'messages' ? history.limits.messages : metric.limit(history.limits);
    if (limit === null) return [];
    const used = metric.shown(today[metric.key]);
    const fraction = limit > 0 ? Math.min(1, used / limit) : 1;
    const state: MeterState = used >= limit ? 'reached' : fraction >= 0.8 ? 'near' : 'ok';
    const unit = metric.key === 'speechSeconds' ? ' min' : '';
    return [
      {
        key: metric.key,
        label: metric.label,
        figure: `${metric.short(used, locale)} of ${metric.short(limit, locale)}${unit}`,
        fraction,
        state,
        note: state === 'reached' ? 'Limit reached' : state === 'near' ? 'Nearly used up' : null,
      },
    ];
  });
}

/** When the limits start again, as a sentence, in the reader's time. */
export function resetText(history: UsageHistory, now: Date, time: TimeOptions = {}): string {
  return `The daily limits start again ${whenText(history.resetsAt, now, time)}.`;
}

/** A day ('2026-12-15', a UTC day) as "15 Dec" in the reader's language. */
export function dayLabel(day: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

/**
 * The top of a chart's scale: a round number at or above both the largest value and the
 * limit, so the limit's line is always inside the chart. At least 1.
 */
export function scaleTop(values: readonly number[], limit: number | null): number {
  const highest = Math.max(1, limit ?? 0, ...values);
  const magnitude = 10 ** Math.floor(Math.log10(highest));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    const top = step * magnitude;
    if (top >= highest) return top;
  }
  return 10 * magnitude;
}
