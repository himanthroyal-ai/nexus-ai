import type { DailyUsage } from '@nexus/shared';
import { whenText, type TimeOptions } from './time';

/** What the sidebar's daily meter shows. */
export interface UsageView {
  /** "12 / 40": answers today against the cap in force now. */
  readonly count: string;
  /** How full the bar is, from 0 to 1. */
  readonly fraction: number;
  /** No more answers today. */
  readonly reached: boolean;
  /** When the count starts again, or that it has run out until then. */
  readonly reset: string;
  /** Set while the cap is lower than usual, because the free models are running low. */
  readonly lowered: string | null;
}

export function usageView(usage: DailyUsage, now: Date, time: TimeOptions = {}): UsageView {
  const { messages, cap, fullCap } = usage;
  const reached = messages >= cap;
  const when = whenText(usage.resetsAt, now, time);
  return {
    count: `${messages.toLocaleString(time.locale)} / ${cap.toLocaleString(time.locale)}`,
    fraction: Math.min(1, messages / cap),
    reached,
    reset: reached ? `Limit reached. Starts again ${when}.` : `Starts again ${when}.`,
    lowered:
      cap < fullCap
        ? `Usually ${fullCap.toLocaleString(time.locale)}: lowered while the free models are busy.`
        : null,
  };
}
