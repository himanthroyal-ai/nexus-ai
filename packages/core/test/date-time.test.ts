import { describe, expect, it } from 'vitest';
import { dateTimeAnswer, dateTimeTool, isTimeZone, runTool, type DateTimeArgs } from '../src';

/** 15:30 on Sunday 13 December 2026 in India. */
const NOW = new Date('2026-12-13T10:00:00.000Z');
const KOLKATA = 'Asia/Kolkata';

const answer = (args: DateTimeArgs, zone = KOLKATA) => dateTimeAnswer(args, NOW, zone).text;

describe('dateTimeAnswer', () => {
  it('tells the time now, in the user’s zone or another', () => {
    expect(answer({ operation: 'now' })).toBe(
      'It is Sunday 13 December 2026, 15:30 in Asia/Kolkata (UTC+05:30). ' +
        'ISO: 2026-12-13T15:30:00+05:30.',
    );
    expect(answer({ operation: 'now', timeZone: 'America/New_York' })).toBe(
      'It is Sunday 13 December 2026, 05:00 in America/New_York (UTC-05:00). ' +
        'ISO: 2026-12-13T05:00:00-05:00.',
    );
  });

  it('describes a date: weekday, ISO week, day of the year, and how far off it is', () => {
    expect(answer({ operation: 'describe', date: '2026-12-25' })).toBe(
      '2026-12-25 is Friday 25 December 2026: day 359 of 2026, ISO week 52 of 2026, ' +
        'quarter 4. December 2026 has 31 days, and 2026 is not a leap year. It is 12 days ' +
        'from today (today is 2026-12-13 in Asia/Kolkata).',
    );
    // 2026 starts on a Thursday, so it has an ISO week 53, which 1 January 2027 is in.
    expect(answer({ operation: 'describe', date: '2027-01-01' })).toContain('ISO week 53 of 2026');
    expect(answer({ operation: 'describe', date: '2024-02-29' })).toContain(
      'is Thursday 29 February 2024: day 60 of 2024, ISO week 9 of 2024, quarter 1. ' +
        'February 2024 has 29 days, and 2024 is a leap year.',
    );
    expect(answer({ operation: 'describe', date: '2026-12-12T08:15' })).toContain(
      '2026-12-12 08:15 is Saturday 12 December 2026',
    );
    expect(answer({ operation: 'describe', date: '2026-12-12' })).toContain('It is yesterday');
    expect(answer({ operation: 'describe', date: '0033-04-03' })).toContain('is Sunday 3 April 33');
  });

  it('counts the days, calendar months and weekdays between two dates', () => {
    expect(answer({ operation: 'difference', date: '2026-12-13', to: '2027-03-01' })).toBe(
      'From 2026-12-13 to 2027-03-01: 78 days (11 weeks and 1 day), or 2 months and 16 ' +
        'days. Weekdays (Monday to Friday) from the first date up to, but not including, ' +
        'the second: 55.',
    );
    expect(answer({ operation: 'difference', date: '2027-03-01', to: '2026-12-13' })).toContain(
      '78 days back',
    );
    expect(answer({ operation: 'difference', date: '2026-01-31', to: '2026-02-28' })).toContain(
      'or 1 month.',
    );
    expect(answer({ operation: 'difference', date: '2020-02-29', to: '2026-12-13' })).toContain(
      'or 6 years, 9 months and 14 days.',
    );
    expect(answer({ operation: 'difference', date: '2026-12-13', to: '2026-12-13' })).toContain(
      ': 0 days (0 weeks and 0 days), or 0 days.',
    );
    const output = dateTimeAnswer(
      { operation: 'difference', date: '2026-12-14', to: '2026-12-21' },
      NOW,
      KOLKATA,
    ).output;
    expect(output).toEqual({
      days: 7,
      calendar: { years: 0, months: 0, days: 7 },
      weekdays: 5,
    });
  });

  it('measures time between moments, across a change of the clocks', () => {
    expect(
      answer({ operation: 'difference', date: '2026-12-13T09:00', to: '2026-12-14T17:30' }),
    ).toBe(
      'From 2026-12-13 09:00 to 2026-12-14 17:30 in Asia/Kolkata: 1 day, 8 hours and 30 ' +
        'minutes (1950 minutes in all).',
    );
    // New York's clocks go forward an hour at 02:00 on 8 March 2026.
    expect(
      answer({
        operation: 'difference',
        date: '2026-03-08T00:00',
        to: '2026-03-08T12:00',
        timeZone: 'America/New_York',
      }),
    ).toContain(': 11 hours (660 minutes in all).');
    expect(
      answer({ operation: 'difference', date: '2026-12-13T10:00Z', to: '2026-12-13T10:00' }),
    ).toContain(': 5 hours and 30 minutes back (-330 minutes in all).');
  });

  it('adds to a date, keeping to the end of a shorter month', () => {
    expect(answer({ operation: 'add', date: '2026-01-31', amount: 1, unit: 'months' })).toBe(
      '2026-01-31 + 1 month = 2026-02-28 (Saturday 28 February 2026). February has no day ' +
        "31, so it is the month's last day.",
    );
    expect(answer({ operation: 'add', date: '2024-01-31', amount: 1, unit: 'months' })).toContain(
      '= 2024-02-29',
    );
    expect(answer({ operation: 'add', date: '2024-02-29', amount: 1, unit: 'years' })).toContain(
      '= 2025-02-28',
    );
    expect(answer({ operation: 'add', date: '2026-12-13', amount: 100, unit: 'days' })).toBe(
      '2026-12-13 + 100 days = 2027-03-23 (Tuesday 23 March 2027).',
    );
    expect(answer({ operation: 'add', date: '2026-12-13', amount: -2, unit: 'weeks' })).toBe(
      '2026-12-13 - 2 weeks = 2026-11-29 (Sunday 29 November 2026).',
    );
    expect(
      answer({
        operation: 'add',
        date: '2026-03-08T01:30',
        amount: 1,
        unit: 'hours',
        timeZone: 'America/New_York',
      }),
    ).toBe(
      '2026-03-08 01:30 + 1 hour = 2026-03-08 03:30 (Sunday 8 March 2026) in America/New_York.',
    );
    expect(answer({ operation: 'add', date: '2026-12-13', amount: 90, unit: 'minutes' })).toContain(
      '= 2026-12-13 01:30',
    );
    expect(() => answer({ operation: 'add', date: '9999-12-31', amount: 1, unit: 'days' })).toThrow(
      'The result is outside the years 1 to 9999.',
    );
  });

  it('converts a time between zones, also one given with its own offset', () => {
    expect(
      answer({ operation: 'convert', date: '2026-12-13T18:30', toTimeZone: 'Europe/London' }),
    ).toBe(
      '2026-12-13 18:30 in Asia/Kolkata (UTC+05:30) is 2026-12-13 13:00 in Europe/London ' +
        '(UTC+00:00), Sunday 13 December 2026.',
    );
    expect(
      answer(
        { operation: 'convert', date: '2026-07-01T12:00:00Z', toTimeZone: 'America/Los_Angeles' },
        'UTC',
      ),
    ).toContain('is 2026-07-01 05:00 in America/Los_Angeles (UTC-07:00)');
    // 01:30 happens twice when New York's clocks go back on 1 November 2026: the first counts.
    expect(
      answer({
        operation: 'convert',
        date: '2026-11-01T01:30',
        timeZone: 'America/New_York',
        toTimeZone: 'UTC',
      }),
    ).toContain('is 2026-11-01 05:30 in UTC');
  });

  it('says what is wrong with a date or a zone', () => {
    expect(() => answer({ operation: 'describe', date: '2026-02-30' })).toThrow(
      'date is not a real date or time: 2026-02-30.',
    );
    expect(() => answer({ operation: 'describe', date: '25/12/2026' })).toThrow(
      'date must be a date like 2026-12-25',
    );
    expect(() => answer({ operation: 'difference', date: '2026-12-13', to: '2026-13-01' })).toThrow(
      'to is not a real date',
    );
    expect(() => answer({ operation: 'now', timeZone: 'IST' })).toThrow(
      'timeZone must be an IANA time zone, such as Asia/Kolkata or America/New_York, not "IST".',
    );
  });
});

describe('isTimeZone', () => {
  it('knows IANA zones, and nothing else', () => {
    expect(isTimeZone('Asia/Kolkata')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(isTimeZone('Etc/GMT+5')).toBe(true);
    expect(isTimeZone('Mars/Olympus_Mons')).toBe(false);
    // Abbreviations the runtime would take, and get wrong: EST would be Panama's.
    expect(isTimeZone('IST')).toBe(false);
    expect(isTimeZone('EST')).toBe(false);
    expect(isTimeZone('')).toBe(false);
  });
});

describe('dateTimeTool', () => {
  const run = async (tool: ReturnType<typeof dateTimeTool>, json: string) => {
    const call = tool.check(json);
    if (!call.ok) return call.problem;
    return runTool(tool, call, {
      nonce: 'n0nce1234567890ab',
      signal: new AbortController().signal,
      now: () => NOW,
    });
  };

  it('answers in the user’s zone, or UTC when it has none that works', async () => {
    expect(await run(dateTimeTool({ timeZone: KOLKATA }), '{"operation":"now"}')).toMatchObject({
      status: 'succeeded',
      result: {
        summary: 'Checked the time: 15:30 on 2026-12-13 in Asia/Kolkata',
        output: {
          operation: 'now',
          now: '2026-12-13T15:30:00',
          timeZone: KOLKATA,
          offset: 'UTC+05:30',
        },
      },
    });
    expect(
      await run(dateTimeTool({ timeZone: 'Nowhere/Here' }), '{"operation":"now"}'),
    ).toMatchObject({
      status: 'succeeded',
      content: expect.stringContaining('10:00 in UTC') as unknown,
    });
    expect(await run(dateTimeTool(), '{"operation":"now"}')).toMatchObject({
      content: expect.stringContaining('in UTC') as unknown,
    });
  });

  it('asks for what an operation needs', async () => {
    const tool = dateTimeTool();
    expect(await run(tool, '{"operation":"add","date":"2026-12-13"}')).toBe(
      "The arguments don't fit the tool's schema: amount: add needs amount; unit: add needs unit.",
    );
    expect(await run(tool, '{"operation":"convert","date":"2026-12-13T10:00"}')).toBe(
      "The arguments don't fit the tool's schema: toTimeZone: convert needs toTimeZone.",
    );
    expect(await run(tool, '{"operation":"describe"}')).toBe(
      "The arguments don't fit the tool's schema: date: describe needs date.",
    );
    expect(await run(tool, '{"operation":"describe","date":"someday"}')).toMatchObject({
      status: 'failed',
      content:
        'The call failed: date must be a date like 2026-12-25, or a date and time like ' +
        '2026-12-25T18:30.',
    });
  });
});
