/**
 * The project chosen last, remembered on this device (localStorage). It belongs to whoever is
 * signed in: signing out forgets it (`AuthProvider`), as it does the files kept in this browser.
 * Kept apart from `@/lib/projects` so the auth provider needn't load the API client.
 */

const STORAGE_KEY = 'nexus-project';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The project chosen last time on this device: its id, or null for Personal. */
export function storedProject(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value !== null && UUID.test(value) ? value : null;
  } catch {
    // Storage may be blocked; Personal it is.
    return null;
  }
}

export function storeProject(id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Not remembered; the choice still holds until the page is left.
  }
}

/** Forgets the choice: on sign-out, so nothing of the account stays in this browser. */
export function forgetStoredProject(): void {
  storeProject(null);
}
