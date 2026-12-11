export type Theme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'nexus-theme';
export const DEFAULT_THEME: Theme = 'dark';

/**
 * Runs inline in <head> before first paint so the stored theme is applied without a flash.
 * Kept tiny and static: its SHA-256 hash is added to the Content-Security-Policy at build time.
 */
export const THEME_INIT_SCRIPT = `(function(){var d=document.documentElement;var t='${DEFAULT_THEME}';try{var s=localStorage.getItem('${THEME_STORAGE_KEY}');if(s==='light'||s==='dark')t=s;}catch(e){}d.classList.remove('light','dark');d.classList.add(t);d.style.colorScheme=t;})();`;

export function readTheme(): Theme {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(theme);
  root.style.colorScheme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the choice still applies now.
  }
}
