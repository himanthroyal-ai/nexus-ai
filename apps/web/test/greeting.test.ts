import { describe, expect, it } from 'vitest';
import { greetingName } from '@/lib/greeting';

describe('greetingName', () => {
  it('greets by the first word of the display name', () => {
    expect(greetingName('Asha Rao')).toBe('Asha');
    expect(greetingName('  Ravi   Kumar ')).toBe('Ravi');
  });

  it('writes a name in capitals the usual way', () => {
    expect(greetingName('BONDALAKUNTA HIMANTH')).toBe('Bondalakunta');
    expect(greetingName('ÉMILE')).toBe('Émile');
  });

  it('leaves names that are meant that way alone', () => {
    expect(greetingName('McDonald')).toBe('McDonald');
    expect(greetingName('J')).toBe('J');
    expect(greetingName('JR.')).toBe('Jr.');
    // Scripts without capitals are untouched.
    expect(greetingName('हिमंत')).toBe('हिमंत');
  });

  it('has no name to give for an empty or missing one', () => {
    expect(greetingName(null)).toBeNull();
    expect(greetingName(undefined)).toBeNull();
    expect(greetingName('   ')).toBeNull();
  });
});
