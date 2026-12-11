// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, readTheme, THEME_STORAGE_KEY } from '@/lib/theme';

const root = () => document.documentElement;

afterEach(() => {
  root().className = '';
  root().style.colorScheme = '';
  localStorage.clear();
});

describe('applyTheme', () => {
  it('switches the class, color scheme and stored choice together', () => {
    root().classList.add('dark');

    applyTheme('light');

    expect([...root().classList]).toEqual(['light']);
    expect(root().style.colorScheme).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(readTheme()).toBe('light');
  });

  it('still applies the theme when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage is disabled', 'SecurityError');
    });
    root().classList.add('light');

    expect(() => {
      applyTheme('dark');
    }).not.toThrow();
    expect(readTheme()).toBe('dark');
    expect(root().style.colorScheme).toBe('dark');
  });
});

describe('readTheme', () => {
  it('reads dark unless the page is explicitly light', () => {
    expect(readTheme()).toBe('dark');
    root().classList.add('light');
    expect(readTheme()).toBe('light');
  });
});
