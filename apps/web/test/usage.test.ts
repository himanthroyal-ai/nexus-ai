import { describe, expect, it } from 'vitest';
import { usageView } from '@/lib/usage';

const INDIA = { locale: 'en-GB', timeZone: 'Asia/Kolkata' };
const RESETS_AT = '2026-12-13T00:00:00.000Z';

describe('usageView', () => {
  it('shows answers today against the cap, and when the count starts again', () => {
    const view = usageView(
      { messages: 12, cap: 40, fullCap: 40, resetsAt: RESETS_AT },
      new Date('2026-12-12T20:00:00.000Z'),
      INDIA,
    );
    expect(view).toEqual({
      count: '12 / 40',
      fraction: 0.3,
      reached: false,
      reset: 'Starts again at 5:30.',
      lowered: null,
    });
  });

  it('says so when the cap is lowered, and when it has been reached', () => {
    const view = usageView(
      { messages: 25, cap: 20, fullCap: 40, resetsAt: RESETS_AT },
      new Date('2026-12-12T17:00:00.000Z'),
      INDIA,
    );
    expect(view).toEqual({
      count: '25 / 20',
      fraction: 1,
      reached: true,
      reset: 'Limit reached. Starts again tomorrow at 5:30.',
      lowered: 'Usually 40: lowered while the free models are busy.',
    });
  });
});
