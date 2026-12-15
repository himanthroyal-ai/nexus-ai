import type { UsageDay, UsageHistory } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  dayLabel,
  METRICS,
  resetText,
  scaleTop,
  todayMeters,
  type MetricKey,
} from '@/lib/usage-history';

const metric = (key: MetricKey) => {
  const found = METRICS.find((item) => item.key === key);
  if (!found) throw new Error(`no metric ${key}`);
  return found;
};

const LIMITS: UsageHistory['limits'] = {
  messages: 40,
  messagesFull: 40,
  webSearches: 20,
  speechSeconds: 900,
  pictures: 40,
};

const day = (date: string, values: Partial<Omit<UsageDay, 'day'>> = {}): UsageDay => ({
  day: date,
  messages: 0,
  tokens: 0,
  webSearches: 0,
  speechSeconds: 0,
  pictures: 0,
  ...values,
});

const history = (
  today: Partial<Omit<UsageDay, 'day'>>,
  limits: Partial<UsageHistory['limits']> = {},
): UsageHistory => ({
  today: '2026-12-15',
  resetsAt: '2026-12-16T00:00:00.000Z',
  days: [day('2026-12-14', { messages: 39 }), day('2026-12-15', today)],
  limits: { ...LIMITS, ...limits },
});

describe('METRICS', () => {
  it('lists the five measures in the order the page shows them', () => {
    expect(METRICS.map((item) => item.key)).toEqual([
      'messages',
      'tokens',
      'webSearches',
      'speechSeconds',
      'pictures',
    ]);
  });

  it('shows voice in minutes to a tenth, and every other measure as stored', () => {
    const voice = metric('speechSeconds');
    expect(voice.shown(95)).toBe(1.6);
    expect(voice.shown(900)).toBe(15);
    expect(voice.shown(2)).toBe(0);
    expect(voice.shown(3)).toBe(0.1);
    for (const key of ['messages', 'tokens', 'webSearches', 'pictures'] as const) {
      expect(metric(key).shown(95)).toBe(95);
    }
  });

  it.each([
    ['messages', 1, '1 message'],
    ['messages', 7, '7 messages'],
    ['messages', 1234, '1,234 messages'],
    ['tokens', 1, '1 token'],
    ['tokens', 12345, '12,345 tokens'],
    ['webSearches', 1, '1 search'],
    ['webSearches', 0, '0 searches'],
    ['speechSeconds', 1.5, '1.5 min'],
    ['pictures', 1, '1 picture'],
    ['pictures', 2, '2 pictures'],
  ] satisfies [MetricKey, number, string][])('writes %s %d as "%s"', (key, value, text) => {
    expect(metric(key).format(value, 'en')).toBe(text);
  });

  it('writes tokens short on an axis, and the others in full', () => {
    expect(metric('tokens').short(12_345, 'en')).toBe('12.3K');
    expect(metric('tokens').short(950, 'en')).toBe('950');
    expect(metric('messages').short(1234, 'en')).toBe('1,234');
    expect(metric('speechSeconds').short(1.25, 'en')).toBe('1.3');
  });

  it('draws the usual limit for each measure, voice in minutes, and none for tokens', () => {
    const limits = { ...LIMITS, messages: 10 };
    expect(metric('messages').limit(limits)).toBe(40);
    expect(metric('tokens').limit(limits)).toBeNull();
    expect(metric('webSearches').limit(limits)).toBe(20);
    expect(metric('speechSeconds').limit(limits)).toBe(15);
    expect(metric('pictures').limit(limits)).toBe(40);
  });
});

describe('todayMeters', () => {
  it("measures today's use against each limit, without tokens, which have none", () => {
    const meters = todayMeters(
      history({ messages: 7, tokens: 9000, webSearches: 2, speechSeconds: 95, pictures: 1 }),
      'en',
    );
    expect(meters).toEqual([
      {
        key: 'messages',
        label: 'Messages',
        figure: '7 of 40',
        fraction: 7 / 40,
        state: 'ok',
        note: null,
      },
      {
        key: 'webSearches',
        label: 'Web searches',
        figure: '2 of 20',
        fraction: 0.1,
        state: 'ok',
        note: null,
      },
      {
        key: 'speechSeconds',
        label: 'Voice',
        figure: '1.6 of 15 min',
        fraction: 1.6 / 15,
        state: 'ok',
        note: null,
      },
      {
        key: 'pictures',
        label: 'Pictures',
        figure: '1 of 40',
        fraction: 1 / 40,
        state: 'ok',
        note: null,
      },
    ]);
  });

  it("uses today's own message limit when it is lower than the usual one", () => {
    const [messages] = todayMeters(history({ messages: 9 }, { messages: 10 }), 'en');
    expect(messages).toMatchObject({ figure: '9 of 10', fraction: 0.9, state: 'near' });
  });

  it('is near from 80% used, says so in words, and reached at the limit', () => {
    const states = [31, 32, 39, 40].map((messages) => {
      const [meter] = todayMeters(history({ messages }), 'en');
      return [meter?.state, meter?.note];
    });
    expect(states).toEqual([
      ['ok', null],
      ['near', 'Nearly used up'],
      ['near', 'Nearly used up'],
      ['reached', 'Limit reached'],
    ]);
  });

  it('fills the bar no further than full when the use is over the limit', () => {
    const [messages] = todayMeters(history({ messages: 45 }, { messages: 30 }), 'en');
    expect(messages).toMatchObject({ fraction: 1, state: 'reached', figure: '45 of 30' });
  });

  it('counts a limit of 0 as reached, with a full bar', () => {
    const [messages] = todayMeters(history({}, { messages: 0 }), 'en');
    expect(messages).toMatchObject({ fraction: 1, state: 'reached', note: 'Limit reached' });
  });

  it('reads the last day as today', () => {
    const [messages] = todayMeters(history({ messages: 3 }), 'en');
    expect(messages?.figure).toBe('3 of 40');
  });

  it('has no meters without days', () => {
    expect(todayMeters({ ...history({}), days: [] })).toEqual([]);
  });
});

describe('resetText', () => {
  it('says when the limits start again, in the reader’s time', () => {
    const text = resetText(history({}), new Date('2026-12-15T10:00:00.000Z'), {
      locale: 'en-GB',
      timeZone: 'Asia/Kolkata',
    });
    expect(text).toBe('The daily limits start again tomorrow at 5:30.');
  });
});

describe('dayLabel', () => {
  it('names a UTC day as day and month, whatever the reader’s zone', () => {
    expect(dayLabel('2026-12-15', 'en-GB')).toBe('15 Dec');
    expect(dayLabel('2027-01-01', 'en-GB')).toBe('1 Jan');
    // West of UTC, midnight UTC is still the day before: the label must not follow it.
    const zone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(dayLabel('2026-12-15', 'en-GB')).toBe('15 Dec');
    } finally {
      process.env.TZ = zone;
    }
  });
});

describe('scaleTop', () => {
  it.each([
    [[], null, 1],
    [[0, 0], null, 1],
    [[3], null, 3],
    [[7], 40, 40],
    [[41], 40, 50],
    [[0.4], 15, 15],
    [[16], 15, 20],
    [[101], null, 150],
    [[999], null, 1000],
    [[12_345], null, 15_000],
    [[3, 61], null, 80],
  ] satisfies [number[], number | null, number][])(
    'puts the top of %j with limit %s at %d',
    (values, limit, top) => {
      expect(scaleTop(values, limit)).toBe(top);
    },
  );
});
