import type { Tables } from './database.types';
import { dbFailure } from './errors';
import { systemDb } from './system-db';

export type ProfileRow = Tables<'profiles'>;

export interface OnboardingRecord {
  termsVersion: string;
  displayName?: string | undefined;
  timezone?: string | undefined;
}

/**
 * Server-only writes, made with the secret key (SECURITY §3.4). Every function takes the
 * owner's id from the verified token, never from a request body. Keep this surface small:
 * each function is a reviewed exception to Row Level Security.
 */
export interface SystemRepo {
  /** Records 18+ confirmation and terms acceptance after the Turnstile check passed. */
  completeOnboarding(ownerId: string, record: OnboardingRecord): Promise<ProfileRow>;
}

export function systemRepo(env: Cloudflare.Env): SystemRepo {
  const db = systemDb(env);
  return {
    async completeOnboarding(ownerId, record) {
      const { data, error, status } = await db
        .rpc('complete_onboarding', {
          p_owner_id: ownerId,
          p_terms_version: record.termsVersion,
          p_display_name: record.displayName,
          p_timezone: record.timezone,
        })
        .single();
      if (error) throw dbFailure(error, status, { notFound: 'Your account was not found.' });
      return data;
    },
  };
}
