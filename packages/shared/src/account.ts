import { z } from 'zod';

/**
 * Version of the terms of use that onboarding asks users to accept. Changing it sends every
 * user through onboarding again before they can chat.
 */
export const TERMS_VERSION = '2026-12-11';

/** Action name of the onboarding Turnstile widget; the API checks it with real keys. */
export const ONBOARDING_TURNSTILE_ACTION = 'onboarding';

/**
 * An IANA time zone name such as Asia/Kolkata. Only the shape is checked, as in the database;
 * code that formats dates with it falls back to UTC for an unknown zone.
 */
export const TimezoneSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/, 'Expected an IANA time zone name');

export const RESPONSE_STYLES = ['balanced', 'concise', 'detailed'] as const;
export const THEMES = ['system', 'dark', 'light'] as const;

/** Mirrors the user-editable columns of `user_preferences` and their checks. */
export const PreferencesSchema = z.object({
  customInstructions: z.string().max(4000),
  responseStyle: z.enum(RESPONSE_STYLES),
  /** BCP 47 language tag, e.g. en, hi, pt-BR. */
  preferredLanguage: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/),
  defaultModel: z.string().min(1).max(128),
  memoryEnabled: z.boolean(),
  memoryAutoExtract: z.boolean(),
  webSearchDefault: z.boolean(),
  /** May providers whose free tier can train on prompts (Gemini) answer? Off by default. */
  allowTrainingProviders: z.boolean(),
  theme: z.enum(THEMES),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

/** PATCH body: one or more preferences, and nothing else. */
export const PreferencesPatchSchema = PreferencesSchema.partial()
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, 'Send at least one preference.');
export type PreferencesPatch = z.infer<typeof PreferencesPatchSchema>;

export const ProfileSchema = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  timezone: z.string().nullable(),
});
export type Profile = z.infer<typeof ProfileSchema>;

/**
 * PATCH body for the profile: a name (blank clears it) and a time zone. The database allows
 * users to change only these columns of their own row.
 */
export const ProfilePatchSchema = z
  .strictObject({
    displayName: z.string().trim().max(80).nullable().optional(),
    timezone: TimezoneSchema.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, 'Send at least one field.');
export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

/** What the person types to confirm deleting their account. */
export const DELETE_ACCOUNT_CONFIRMATION = 'DELETE';

/**
 * Deleting an account needs a sign-in this recent, so a session left open, or a stolen token,
 * can't erase someone's account.
 */
export const RECENT_SIGN_IN_MINUTES = 15;

export const DeleteAccountRequestSchema = z.strictObject({
  confirmation: z.literal(DELETE_ACCOUNT_CONFIRMATION),
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

/**
 * The data download (GET /api/v1/me/export): what it is and whose, then a list for each kind
 * of data, with the database's own column names.
 */
export const AccountExportSchema = z.looseObject({
  format: z.literal('nexus-export'),
  version: z.literal(1),
  exported_at: z.string(),
  account_id: z.uuid(),
});
export type AccountExport = z.infer<typeof AccountExportSchema>;

/** A device signed in to the account: one Supabase session (GET /api/v1/me/sessions). */
export const DeviceSessionSchema = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime(),
  /** How the browser described itself when it signed in; null when it didn't say. */
  userAgent: z.string().max(300).nullable(),
  /** The device that asked. */
  current: z.boolean(),
});
export type DeviceSession = z.infer<typeof DeviceSessionSchema>;

/** This device first, then the most recently active. */
export const DeviceSessionListSchema = z.object({ sessions: z.array(DeviceSessionSchema) });
export type DeviceSessionList = z.infer<typeof DeviceSessionListSchema>;

export const MeResponseSchema = z.object({
  profile: ProfileSchema,
  preferences: PreferencesSchema,
  /** 18+ confirmed and the current terms accepted. Until then the UI shows onboarding. */
  onboarded: z.boolean(),
  isAdmin: z.boolean(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** Today's messages (UTC day) against the daily cap, for the sidebar's meter. */
export const DailyUsageSchema = z.object({
  /** Answers counted today. */
  messages: z.number().int().nonnegative(),
  /** The cap that applies now: lower than `fullCap` while today's free capacity runs low. */
  cap: z.number().int().positive(),
  fullCap: z.number().int().positive(),
  /** When the count starts again: the next midnight UTC. */
  resetsAt: z.iso.datetime(),
});
export type DailyUsage = z.infer<typeof DailyUsageSchema>;

/** One UTC day's use (GET /api/v1/me/usage/history). */
export const UsageDaySchema = z.object({
  day: z.iso.date(),
  messages: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  webSearches: z.number().int().nonnegative(),
  /** Speech heard, in seconds. */
  speechSeconds: z.number().int().nonnegative(),
  pictures: z.number().int().nonnegative(),
});
export type UsageDay = z.infer<typeof UsageDaySchema>;

/** The last days of use, oldest first and ending today, with the daily limits. */
export const UsageHistorySchema = z.object({
  /** Today, as a UTC day: the limits count UTC days. */
  today: z.iso.date(),
  /** When today's counts start again: the next midnight UTC. */
  resetsAt: z.iso.datetime(),
  days: z.array(UsageDaySchema),
  limits: z.object({
    /** Today's message cap: lower than `messagesFull` while the free models run low. */
    messages: z.number().int().positive(),
    messagesFull: z.number().int().positive(),
    /** The usual number a day; a day's share is lower while free searches run low. */
    webSearches: z.number().int().positive(),
    speechSeconds: z.number().int().positive(),
    pictures: z.number().int().positive(),
  }),
});
export type UsageHistory = z.infer<typeof UsageHistorySchema>;

export const OnboardingRequestSchema = z.strictObject({
  /** Token from the Turnstile widget on the onboarding page. */
  turnstileToken: z.string().min(1).max(2048),
  confirmAdult: z.literal(true),
  termsVersion: z.literal(TERMS_VERSION),
  /** The data-policy choice: may free-tier providers that can train on prompts answer? */
  allowTrainingProviders: z.boolean(),
  /** May NEXUS remember useful things about the user (ARCHITECTURE §9)? On unless they say no. */
  memoryEnabled: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  timezone: TimezoneSchema.optional(),
});
export type OnboardingRequest = z.infer<typeof OnboardingRequestSchema>;
