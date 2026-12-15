'use client';

import type { Preferences, PreferencesPatch } from '@nexus/shared';
import { useCallback } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import { updatePreferences } from '@/lib/api';

/**
 * Saves a preference change: it shows at once, takes the saved values when the server answers,
 * and goes back if the server refuses it. Only the changed preferences are touched, so changes
 * saved at the same time don't undo each other. Resolves to whether it was saved.
 */
export function useSavePreferences(): (patch: PreferencesPatch) => Promise<boolean> {
  const { state, updateMe } = useAuth();
  const current = state.status === 'signed_in' ? state.me?.preferences : undefined;

  return useCallback(
    async (patch: PreferencesPatch) => {
      if (!current) return false;
      const keys = Object.keys(patch) as (keyof Preferences)[];
      const pick = (from: Preferences): Partial<Preferences> =>
        Object.fromEntries(keys.map((key) => [key, from[key]]));
      const before = pick(current);
      const apply = (values: Partial<Preferences>) => {
        updateMe((me) => ({ ...me, preferences: { ...me.preferences, ...values } }));
      };
      apply(patch);
      try {
        apply(pick(await updatePreferences(patch)));
        return true;
      } catch {
        apply(before);
        return false;
      }
    },
    [current, updateMe],
  );
}
