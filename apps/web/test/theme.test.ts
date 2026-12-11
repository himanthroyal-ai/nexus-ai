import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from '@/lib/theme';

/** Runs the inline theme script against a minimal fake DOM, as the browser would. */
function runInitScript(storage: { getItem: (key: string) => string | null }) {
  const classes = new Set(['dark']);
  const documentElement = {
    classList: {
      add: (...names: string[]) => {
        for (const name of names) classes.add(name);
      },
      remove: (...names: string[]) => {
        for (const name of names) classes.delete(name);
      },
    },
    style: { colorScheme: '' },
  };
  runInNewContext(THEME_INIT_SCRIPT, { document: { documentElement }, localStorage: storage });
  return { classes: [...classes], colorScheme: documentElement.style.colorScheme };
}

describe('THEME_INIT_SCRIPT', () => {
  it('applies a stored light theme', () => {
    const result = runInitScript({
      getItem: (key) => (key === THEME_STORAGE_KEY ? 'light' : null),
    });
    expect(result).toEqual({ classes: ['light'], colorScheme: 'light' });
  });

  it('defaults to dark when nothing is stored', () => {
    expect(runInitScript({ getItem: () => null })).toEqual({
      classes: ['dark'],
      colorScheme: 'dark',
    });
  });

  it('ignores unexpected stored values', () => {
    expect(runInitScript({ getItem: () => 'neon"><script>' }).classes).toEqual(['dark']);
  });

  it('survives storage that throws (blocked cookies, private mode)', () => {
    const result = runInitScript({
      getItem: () => {
        throw new Error('SecurityError');
      },
    });
    expect(result).toEqual({ classes: ['dark'], colorScheme: 'dark' });
  });
});
