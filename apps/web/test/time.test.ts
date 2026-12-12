import { describe, expect, it } from 'vitest';
import { whenText } from '@/lib/time';

const INDIA = { locale: 'en-GB', timeZone: 'Asia/Kolkata' };
/** Midnight UTC is 5:30 in the morning in India. */
const MIDNIGHT_UTC = '2026-12-13T00:00:00.000Z';

describe('whenText', () => {
  it('gives the time alone on the same day, in the reader’s time zone', () => {
    // 01:30 on the 13th in India.
    expect(whenText(MIDNIGHT_UTC, new Date('2026-12-12T20:00:00.000Z'), INDIA)).toBe('at 5:30');
    expect(
      whenText('2026-12-13T14:05:00.000Z', new Date('2026-12-13T10:00:00.000Z'), {
        locale: 'en-US',
        timeZone: 'UTC',
      }),
    ).toBe('at 2:05 PM');
  });

  it('says tomorrow, or the date further off', () => {
    // 22:30 on the 12th in India.
    const evening = new Date('2026-12-12T17:00:00.000Z');
    expect(whenText(MIDNIGHT_UTC, evening, INDIA)).toBe('tomorrow at 5:30');
    expect(whenText('2026-12-15T03:30:00.000Z', evening, INDIA)).toBe('on 15 Dec at 9:00');
  });
});
