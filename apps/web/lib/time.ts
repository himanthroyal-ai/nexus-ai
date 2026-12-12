/** The reader's locale and time zone, unless given (as tests do). */
export interface TimeOptions {
  readonly locale?: string;
  readonly timeZone?: string;
}

const DAY_MS = 86_400_000;

/**
 * When something happens, in the reader's own time, as the end of a sentence: "at 14:05",
 * "tomorrow at 05:30", or further off "on 14 Dec at 09:00".
 */
export function whenText(iso: string, now: Date, options: TimeOptions = {}): string {
  const { locale, timeZone } = options;
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone });
  const clock = time.format(at);
  const date = day.format(at);
  if (date === day.format(now)) return `at ${clock}`;
  if (date === day.format(new Date(now.getTime() + DAY_MS))) return `tomorrow at ${clock}`;
  const later = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone });
  return `on ${later.format(at)} at ${clock}`;
}
