import { z } from 'zod';
import { defineTool, ToolError, type Tool } from './tools';

/**
 * Dates and times for the agent (Phase 7): what models get wrong when they work it out
 * themselves. Calendar arithmetic is done on calendar dates, so daylight saving can't shift a
 * day; times in a zone go through the runtime's time zone data (`Intl`).
 */
const MINUTE = 60_000;
const DAY = 86_400_000;

/** A date and time on the wall clock, with no zone. */
interface Civil {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

type Time = Pick<Civil, 'hour' | 'minute' | 'second'>;

/** A date or a date and time, as given. */
interface Moment {
  readonly civil: Civil;
  readonly hasTime: boolean;
}

const MOMENT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const MIDNIGHT: Time = { hour: 0, minute: 0, second: 0 };

/** Milliseconds since 1970 for a UTC wall-clock time; years below 100 stay as they are. */
function utc(c: Pick<Civil, 'year' | 'month' | 'day'> & Partial<Time>): number {
  const date = new Date(Date.UTC(2000, 0, 1, c.hour ?? 0, c.minute ?? 0, c.second ?? 0));
  date.setUTCFullYear(c.year, c.month - 1, c.day);
  return date.getTime();
}

const dayNumber = (c: Pick<Civil, 'year' | 'month' | 'day'>): number => Math.floor(utc(c) / DAY);

function fromDayNumber(days: number, time: Time): Civil {
  const date = new Date(days * DAY);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    ...time,
  };
}

const timeOf = (c: Civil): Time => ({ hour: c.hour, minute: c.minute, second: c.second });

/** Monday is 0, Sunday 6. */
const weekdayIndex = (days: number) => (((days + 3) % 7) + 7) % 7;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * Is the zone a full IANA name the runtime knows, such as Asia/Kolkata, or UTC? Abbreviations
 * are refused though the runtime takes some: IST is India's, Israel's or Ireland's, and it reads
 * EST as Panama's, with no daylight saving, an hour off for New York in summer.
 */
export function isTimeZone(zone: string): boolean {
  if (zone !== 'UTC' && zone !== 'GMT' && !/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(zone)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in `zone` at an instant. */
function civilAt(instant: number, zone: string): Civil {
  let format = zoneFormats.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      era: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    zoneFormats.set(zone, format);
  }
  const parts = new Map(
    format.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
  );
  const field = (name: Intl.DateTimeFormatPartTypes) => Number(parts.get(name));
  return {
    year: field('year'),
    month: field('month'),
    day: field('day'),
    hour: field('hour') % 24,
    minute: field('minute'),
    second: field('second'),
  };
}

/** How far `zone` is ahead of UTC at an instant, in minutes. */
function offsetAt(instant: number, zone: string): number {
  const whole = Math.floor(instant / 1000) * 1000;
  return Math.round((utc(civilAt(whole, zone)) - whole) / MINUTE);
}

/**
 * The instant a wall-clock time in `zone` names. A time that happens twice, when the clocks go
 * back, is the first; one skipped when they go forward moves on by the gap (as Temporal's
 * `compatible` does).
 */
function instantOf(civil: Civil, zone: string): number {
  const wall = utc(civil);
  const before = wall - offsetAt(wall - DAY, zone) * MINUTE;
  const after = wall - offsetAt(wall + DAY, zone) * MINUTE;
  const real = [before, after].filter((instant) => utc(civilAt(instant, zone)) === wall);
  return real.length > 0 ? Math.min(...real) : before;
}

function parseMoment(text: string, zone: string, field: string): Moment {
  const given = text.trim();
  const match = MOMENT.exec(given);
  if (!match) {
    throw new ToolError(
      `${field} must be a date like 2026-12-25, or a date and time like 2026-12-25T18:30.`,
    );
  }
  const [, year, month, day, hour, minute, second, offset] = match;
  const civil: Civil = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour ?? 0),
    minute: Number(minute ?? 0),
    second: Number(second ?? 0),
  };
  if (
    civil.year < 1 ||
    civil.month < 1 ||
    civil.month > 12 ||
    civil.day < 1 ||
    civil.day > daysInMonth(civil.year, civil.month) ||
    civil.hour > 23 ||
    civil.minute > 59 ||
    civil.second > 59
  ) {
    throw new ToolError(`${field} is not a real date or time: ${given}.`);
  }
  if (offset === undefined) return { civil, hasTime: hour !== undefined };
  // A time with its own offset: that instant, on the zone's wall clock.
  const digits = offset.replace(/\D/g, '');
  const minutes =
    offset === 'Z'
      ? 0
      : (offset.startsWith('-') ? -1 : 1) *
        (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
  return { civil: civilAt(utc(civil) - minutes * MINUTE, zone), hasTime: true };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const isoDate = (c: Civil) => `${pad(c.year, 4)}-${pad(c.month)}-${pad(c.day)}`;
const clock = (c: Civil) =>
  `${pad(c.hour)}:${pad(c.minute)}${c.second === 0 ? '' : `:${pad(c.second)}`}`;
const weekdayOf = (c: Civil) => WEEKDAYS[weekdayIndex(dayNumber(c))];
const longDate = (c: Civil) =>
  `${weekdayOf(c)} ${String(c.day)} ${MONTHS[c.month - 1] ?? ''} ${String(c.year)}`;

function offsetLabel(minutes: number): string {
  const whole = Math.abs(minutes);
  return `UTC${minutes < 0 ? '-' : '+'}${pad(Math.floor(whole / 60))}:${pad(whole % 60)}`;
}

/** The ISO week: weeks start on Monday, and week 1 holds the year's first Thursday. */
function isoWeek(c: Civil): { readonly week: number; readonly year: number } {
  const days = dayNumber(c);
  const thursday = fromDayNumber(days - weekdayIndex(days) + 3, MIDNIGHT);
  const first = dayNumber({ year: thursday.year, month: 1, day: 1 });
  return { week: Math.floor((dayNumber(thursday) - first) / 7) + 1, year: thursday.year };
}

/** Whole months on, keeping the day unless the month is shorter. */
function addMonths(c: Civil, months: number): { civil: Civil; clamped: boolean } {
  const total = c.year * 12 + (c.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  const day = Math.min(c.day, daysInMonth(year, month));
  return { civil: { ...c, year, month, day }, clamped: day !== c.day };
}

interface Span {
  readonly years: number;
  readonly months: number;
  readonly days: number;
}

/** Years, months and days from one date to a later one, counted on the calendar. */
function calendarSpan(from: Civil, to: Civil): Span {
  let months = (to.year - from.year) * 12 + (to.month - from.month);
  if (dayNumber(addMonths(from, months).civil) > dayNumber(to)) months -= 1;
  const days = dayNumber(to) - dayNumber(addMonths(from, months).civil);
  return { years: Math.floor(months / 12), months: months % 12, days };
}

/** Monday-to-Friday days from `from` up to, but not including, `to`; negative going back. */
function weekdaysBetween(from: number, to: number): number {
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const weeks = Math.floor((end - start) / 7);
  let count = weeks * 5;
  for (let day = start + weeks * 7; day < end; day++) if (weekdayIndex(day) < 5) count += 1;
  return from <= to ? count : -count;
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? '' : 's'}`;
}

function listed(parts: readonly string[]): string {
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`
    : (parts[0] ?? '');
}

function spanWords(span: Span): string {
  return listed(
    [
      span.years > 0 ? plural(span.years, 'year') : '',
      span.months > 0 ? plural(span.months, 'month') : '',
      span.days > 0 || (span.years === 0 && span.months === 0) ? plural(span.days, 'day') : '',
    ].filter((part) => part !== ''),
  );
}

function durationWords(minutes: number): string {
  return listed(
    [
      minutes >= 1440 ? plural(Math.floor(minutes / 1440), 'day') : '',
      minutes % 1440 >= 60 ? plural(Math.floor((minutes % 1440) / 60), 'hour') : '',
      minutes % 60 > 0 || minutes === 0 ? plural(minutes % 60, 'minute') : '',
    ].filter((part) => part !== ''),
  );
}

function relative(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `${plural(days, 'day')} from today` : `${plural(-days, 'day')} ago`;
}

const OPERATIONS = ['now', 'describe', 'difference', 'add', 'convert'] as const;
const UNITS = ['years', 'months', 'weeks', 'days', 'hours', 'minutes'] as const;

const DateTimeArguments = z
  .strictObject({
    operation: z
      .enum(OPERATIONS)
      .describe(
        'now: the current date and time. describe: the weekday, week number and more of ' +
          'date. difference: the time from date to to. add: date plus amount units (a ' +
          'negative amount goes back). convert: date, a time in timeZone, in toTimeZone.',
      ),
    date: z
      .string()
      .max(40)
      .optional()
      .describe(
        'A date like 2026-12-25, or a date and time like 2026-12-25T18:30, in timeZone ' +
          'unless it has its own offset such as +05:30.',
      ),
    to: z.string().max(40).optional().describe('For difference: the second date or time.'),
    amount: z.int().min(-100_000).max(100_000).optional().describe('For add.'),
    unit: z.enum(UNITS).optional().describe('For add.'),
    timeZone: z
      .string()
      .max(64)
      .optional()
      .describe("An IANA time zone, such as Asia/Kolkata. The user's own when left out."),
    toTimeZone: z.string().max(64).optional().describe('For convert: the zone to convert to.'),
  })
  .superRefine((args, context) => {
    const need = (field: 'date' | 'to' | 'amount' | 'unit' | 'toTimeZone') => {
      if (args[field] === undefined) {
        context.addIssue({
          code: 'custom',
          path: [field],
          message: `${args.operation} needs ${field}`,
        });
      }
    };
    if (args.operation !== 'now') need('date');
    if (args.operation === 'difference') need('to');
    if (args.operation === 'add') {
      need('amount');
      need('unit');
    }
    if (args.operation === 'convert') need('toTimeZone');
  });

export type DateTimeArgs = z.infer<typeof DateTimeArguments>;

function zoneOf(given: string | undefined, fallback: string, field: string): string {
  const zone = given === undefined || given.trim() === '' ? fallback : given.trim();
  if (!isTimeZone(zone)) {
    throw new ToolError(
      `${field} must be an IANA time zone, such as Asia/Kolkata or America/New_York, not ` +
        `${JSON.stringify(zone.slice(0, 64))}.`,
    );
  }
  return zone;
}

function inRange(c: Civil): Civil {
  if (c.year < 1 || c.year > 9999) {
    throw new ToolError('The result is outside the years 1 to 9999.');
  }
  return c;
}

export interface DateTimeAnswer {
  readonly text: string;
  readonly summary: string;
  readonly output: Readonly<Record<string, unknown>>;
}

/** What the arguments ask, worked out at `now`, with `userZone` for a zone left out. */
export function dateTimeAnswer(args: DateTimeArgs, now: Date, userZone: string): DateTimeAnswer {
  const zone = zoneOf(args.timeZone, userZone, 'timeZone');
  const today = civilAt(now.getTime(), zone);
  const moment = (text: string | undefined, field: string) => parseMoment(text ?? '', zone, field);

  switch (args.operation) {
    case 'now': {
      const offset = offsetLabel(offsetAt(now.getTime(), zone));
      const seconds = `${pad(today.hour)}:${pad(today.minute)}:${pad(today.second)}`;
      return {
        text:
          `It is ${longDate(today)}, ${clock(today)} in ${zone} (${offset}). ` +
          `ISO: ${isoDate(today)}T${seconds}${offset.slice(3)}.`,
        summary: `Checked the time: ${clock(today)} on ${isoDate(today)} in ${zone}`,
        output: { now: `${isoDate(today)}T${seconds}`, timeZone: zone, offset },
      };
    }

    case 'describe': {
      const { civil, hasTime } = moment(args.date, 'date');
      const days = dayNumber(civil);
      const week = isoWeek(civil);
      const dayOfYear = days - dayNumber({ year: civil.year, month: 1, day: 1 }) + 1;
      const year = String(civil.year);
      return {
        text:
          `${isoDate(civil)}${hasTime ? ` ${clock(civil)}` : ''} is ${longDate(civil)}: day ` +
          `${String(dayOfYear)} of ${year}, ISO week ${String(week.week)} of ` +
          `${String(week.year)}, quarter ${String(Math.ceil(civil.month / 3))}. ` +
          `${MONTHS[civil.month - 1] ?? ''} ${year} has ` +
          `${String(daysInMonth(civil.year, civil.month))} days, and ${year} is ` +
          `${isLeapYear(civil.year) ? '' : 'not '}a leap year. It is ` +
          `${relative(days - dayNumber(today))} (today is ${isoDate(today)} in ${zone}).`,
        summary: `Checked ${isoDate(civil)}: ${longDate(civil)}`,
        output: {
          date: isoDate(civil),
          weekday: weekdayOf(civil),
          isoWeek: week.week,
          isoWeekYear: week.year,
          dayOfYear,
        },
      };
    }

    case 'difference': {
      const from = moment(args.date, 'date');
      const to = moment(args.to, 'to');
      if (from.hasTime || to.hasTime) {
        const ms = instantOf(to.civil, zone) - instantOf(from.civil, zone);
        const minutes = Math.round(ms / MINUTE);
        const words = durationWords(Math.abs(minutes));
        return {
          text:
            `From ${isoDate(from.civil)} ${clock(from.civil)} to ${isoDate(to.civil)} ` +
            `${clock(to.civil)} in ${zone}: ${words}${minutes < 0 ? ' back' : ''} ` +
            `(${String(minutes)} minutes in all).`,
          summary: `Worked out the time between: ${words}`,
          output: { minutes },
        };
      }
      const start = dayNumber(from.civil);
      const end = dayNumber(to.civil);
      const total = end - start;
      const span =
        total >= 0 ? calendarSpan(from.civil, to.civil) : calendarSpan(to.civil, from.civil);
      const length = plural(Math.abs(total), 'day');
      const weekdays = weekdaysBetween(start, end);
      return {
        text:
          `From ${isoDate(from.civil)} to ${isoDate(to.civil)}: ${length}` +
          `${total < 0 ? ' back' : ''} (${plural(Math.floor(Math.abs(total) / 7), 'week')} and ` +
          `${plural(Math.abs(total) % 7, 'day')}), or ${spanWords(span)}. Weekdays (Monday ` +
          `to Friday) from the first date up to, but not including, the second: ` +
          `${String(Math.abs(weekdays))}.`,
        summary: `Worked out ${length} from ${isoDate(from.civil)} to ${isoDate(to.civil)}`,
        output: { days: total, calendar: span, weekdays },
      };
    }

    case 'add': {
      const { civil, hasTime } = moment(args.date, 'date');
      const amount = args.amount ?? 0;
      const unit = args.unit ?? 'days';
      const byClock = unit === 'hours' || unit === 'minutes';
      let result: Civil;
      let clamped = false;
      if (unit === 'years' || unit === 'months') {
        const moved = addMonths(civil, unit === 'years' ? amount * 12 : amount);
        result = moved.civil;
        clamped = moved.clamped;
      } else if (byClock) {
        const instant = instantOf(civil, zone) + amount * (unit === 'hours' ? 60 : 1) * MINUTE;
        result = civilAt(instant, zone);
      } else {
        const days = dayNumber(civil) + amount * (unit === 'weeks' ? 7 : 1);
        result = fromDayNumber(days, timeOf(civil));
      }
      inRange(result);
      const showTime = hasTime || byClock;
      const shown = (c: Civil) => `${isoDate(c)}${showTime ? ` ${clock(c)}` : ''}`;
      return {
        text:
          `${shown(civil)} ${amount < 0 ? '-' : '+'} ` +
          `${plural(Math.abs(amount), unit.slice(0, -1))} = ${shown(result)} ` +
          `(${longDate(result)})${byClock ? ` in ${zone}` : ''}.` +
          (clamped
            ? ` ${MONTHS[result.month - 1] ?? ''} has no day ${String(civil.day)}, so it is the ` +
              `month's last day.`
            : ''),
        summary: `Worked out ${shown(result)}`,
        output: { result: shown(result) },
      };
    }

    case 'convert': {
      const target = zoneOf(args.toTimeZone, userZone, 'toTimeZone');
      const { civil } = moment(args.date, 'date');
      const instant = instantOf(civil, zone);
      const there = civilAt(instant, target);
      return {
        text:
          `${isoDate(civil)} ${clock(civil)} in ${zone} ` +
          `(${offsetLabel(offsetAt(instant, zone))}) is ${isoDate(there)} ${clock(there)} in ` +
          `${target} (${offsetLabel(offsetAt(instant, target))}), ${longDate(there)}.`,
        summary: `Converted ${clock(civil)} in ${zone} to ${clock(there)} in ${target}`,
        output: {
          from: `${isoDate(civil)}T${clock(civil)}`,
          to: `${isoDate(there)}T${clock(there)}`,
          toTimeZone: target,
        },
      };
    }
  }
}

/** The date and time tool, with the user's own time zone for times given without one. */
export function dateTimeTool(
  options: { readonly timeZone?: string | null | undefined } = {},
): Tool {
  const userZone =
    typeof options.timeZone === 'string' && isTimeZone(options.timeZone) ? options.timeZone : 'UTC';
  return defineTool({
    name: 'date_time',
    version: 1,
    description:
      'Dates and times, worked out exactly: the current date and time in any time zone; the ' +
      'weekday and week of a date; the days, weeks, months and weekdays between two dates; a ' +
      'date plus or minus years, months, weeks, days, hours or minutes; and a time converted ' +
      'from one time zone to another. Use it rather than counting days yourself.',
    permission: 'read_only',
    arguments: DateTimeArguments,
    timeoutMs: 1_000,
    maxResultChars: 2_000,
    maxRequests: 0,
    run: (args, { now }) => {
      const answer = dateTimeAnswer(args, now, userZone);
      return Promise.resolve({
        ...answer,
        output: { operation: args.operation, ...answer.output },
      });
    },
  });
}
