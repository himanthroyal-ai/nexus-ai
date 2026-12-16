import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { AppError } from '@nexus/core';
import {
  AccountExportSchema,
  DailyUsageSchema,
  DeleteAccountRequestSchema,
  DeviceSessionListSchema,
  MeResponseSchema,
  ONBOARDING_TURNSTILE_ACTION,
  OnboardingRequestSchema,
  PreferencesPatchSchema,
  PreferencesSchema,
  ProfilePatchSchema,
  ProfileSchema,
  RECENT_SIGN_IN_MINUTES,
  TERMS_VERSION,
  UsageHistorySchema,
  type DeviceSession,
  type UsageHistory,
  type MeResponse,
  type Preferences,
  type PreferencesPatch,
  type Profile,
  type ProfilePatch,
} from '@nexus/shared';
import { z } from 'zod';
import { verifyTurnstile } from '../auth/turnstile';
import type { Tables, TablesUpdate } from '../db/database.types';
import { dbFailure } from '../db/errors';
import { attachmentFiles, documentFiles, systemRepo } from '../db/system-repo';
import { capacity, turnRepo } from '../db/turn-repo';
import { exportMyData, userDb } from '../db/user-db';
import { validationHook } from '../errors';
import { log, serializeError } from '../log';
import { requireUser, type AuthOptions } from '../middleware/auth';
import { isModelChoice, modelChoices } from '../providers';
import { modelHealth } from '../routing/health';
import type { AuthedEnv } from '../types';
import {
  BAD_MODEL,
  BEARER,
  errorContent,
  FORBIDDEN,
  SIGNED_IN_ERRORS,
  UNKNOWN_MODEL,
} from './responses';

const PROFILE_COLUMNS =
  'id, display_name, avatar_url, timezone, age_confirmed_at, terms_accepted_at, terms_version';
// One literal string, so postgrest-js can infer the row type from it.
const PREFERENCE_COLUMNS =
  'custom_instructions, response_style, preferred_language, default_model, memory_enabled, memory_auto_extract, web_search_default, allow_training_providers, theme';

type ProfileRow = Pick<
  Tables<'profiles'>,
  | 'id'
  | 'display_name'
  | 'avatar_url'
  | 'timezone'
  | 'age_confirmed_at'
  | 'terms_accepted_at'
  | 'terms_version'
>;
type PreferenceRow = Omit<Tables<'user_preferences'>, 'user_id' | 'created_at' | 'updated_at'>;

// The database checks these values; parsing also narrows them to the contract's types.
function toPreferences(row: PreferenceRow): Preferences {
  return PreferencesSchema.parse({
    customInstructions: row.custom_instructions,
    responseStyle: row.response_style,
    preferredLanguage: row.preferred_language,
    defaultModel: row.default_model,
    memoryEnabled: row.memory_enabled,
    memoryAutoExtract: row.memory_auto_extract,
    webSearchDefault: row.web_search_default,
    allowTrainingProviders: row.allow_training_providers,
    theme: row.theme,
  });
}

function toPreferenceUpdate(patch: PreferencesPatch): TablesUpdate<'user_preferences'> {
  // Unset fields stay undefined and are left out of the JSON body, so they do not change.
  return {
    custom_instructions: patch.customInstructions,
    response_style: patch.responseStyle,
    preferred_language: patch.preferredLanguage,
    default_model: patch.defaultModel,
    memory_enabled: patch.memoryEnabled,
    memory_auto_extract: patch.memoryAutoExtract,
    web_search_default: patch.webSearchDefault,
    allow_training_providers: patch.allowTrainingProviders,
    theme: patch.theme,
  };
}

type PublicProfileRow = Pick<ProfileRow, 'id' | 'display_name' | 'avatar_url' | 'timezone'>;
const PUBLIC_PROFILE_COLUMNS = 'id, display_name, avatar_url, timezone';

function toProfile(profile: PublicProfileRow): Profile {
  return {
    id: profile.id,
    displayName: profile.display_name,
    avatarUrl: profile.avatar_url,
    timezone: profile.timezone,
  };
}

function toProfileUpdate(patch: ProfilePatch): TablesUpdate<'profiles'> {
  // A blank name clears it, so the app falls back to the account's email.
  const displayName = patch.displayName === '' ? null : patch.displayName;
  return { display_name: displayName, timezone: patch.timezone };
}

function toMe(profile: ProfileRow, preferences: PreferenceRow, isAdmin: boolean): MeResponse {
  return {
    profile: toProfile(profile),
    preferences: toPreferences(preferences),
    onboarded:
      profile.age_confirmed_at !== null &&
      profile.terms_accepted_at !== null &&
      profile.terms_version === TERMS_VERSION,
    isAdmin,
  };
}

const meResponse = {
  description: 'The signed-in user.',
  content: { 'application/json': { schema: MeResponseSchema } },
};

export const getMeRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Account'],
  summary: 'The signed-in user',
  description: 'Profile, preferences and whether onboarding is complete.',
  security: BEARER,
  responses: { 200: meResponse, ...SIGNED_IN_ERRORS },
});

export const onboardingRoute = createRoute({
  method: 'post',
  path: '/onboarding',
  tags: ['Account'],
  summary: 'Finish onboarding',
  description:
    'Checks the Turnstile token, saves the data-policy choice, then records 18+ confirmation ' +
    'and acceptance of the current terms. Chat is refused until this succeeds.',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: OnboardingRequestSchema } }, required: true },
  },
  responses: { 200: meResponse, ...SIGNED_IN_ERRORS, ...FORBIDDEN },
});

export const patchPreferencesRoute = createRoute({
  method: 'patch',
  path: '/preferences',
  tags: ['Account'],
  summary: 'Change preferences',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: PreferencesPatchSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The preferences after the change.',
      content: { 'application/json': { schema: PreferencesSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...BAD_MODEL,
  },
});

export const patchProfileRoute = createRoute({
  method: 'patch',
  path: '/profile',
  tags: ['Account'],
  summary: 'Change the profile',
  description: 'The display name (blank clears it) and the time zone used for dates.',
  security: BEARER,
  request: {
    body: { content: { 'application/json': { schema: ProfilePatchSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The profile after the change.',
      content: { 'application/json': { schema: ProfileSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const usageRoute = createRoute({
  method: 'get',
  path: '/usage',
  tags: ['Account'],
  summary: 'Today’s messages against the daily cap',
  description:
    'Answers counted today (UTC) and the cap that applies now. While less than half of ' +
    'today’s shared free capacity is left, the cap is lower than the full one (fair share).',
  security: BEARER,
  responses: {
    200: {
      description: 'Today’s usage.',
      content: { 'application/json': { schema: DailyUsageSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

const TOO_MANY_ACCOUNT_CALLS = {
  429: {
    description: 'More than 3 downloads or deletions in a minute; wait, then try again.',
    content: errorContent,
  },
} as const;

export const exportRoute = createRoute({
  method: 'get',
  path: '/export',
  tags: ['Account'],
  summary: 'Download your data',
  description:
    'Everything NEXUS holds about you, as one JSON file: your profile and preferences, ' +
    'conversations and messages, feedback, citations, memories, documents’ details, knowledge ' +
    'bases, pictures’ details, tasks and their steps, usage and your security log. Files ' +
    'themselves, embeddings and search indexes are not included.',
  security: BEARER,
  responses: {
    200: {
      description: 'The data, as a file to save.',
      content: { 'application/json': { schema: AccountExportSchema } },
    },
    ...SIGNED_IN_ERRORS,
    ...TOO_MANY_ACCOUNT_CALLS,
  },
});

export const deleteAccountRoute = createRoute({
  method: 'delete',
  path: '/',
  tags: ['Account'],
  summary: 'Delete your account',
  description:
    'Deletes the account and everything NEXUS holds about you, at once and for good: rows, ' +
    'files and the sign-in. Needs the typed confirmation, and a sign-in in the last ' +
    `${String(RECENT_SIGN_IN_MINUTES)} minutes (otherwise 403 recent_sign_in_required).`,
  security: BEARER,
  request: {
    body: {
      content: { 'application/json': { schema: DeleteAccountRequestSchema } },
      required: true,
    },
  },
  responses: {
    204: { description: 'The account is deleted.' },
    ...SIGNED_IN_ERRORS,
    403: {
      description: 'Sign in again first: the last sign-in is too old.',
      content: errorContent,
    },
    ...TOO_MANY_ACCOUNT_CALLS,
  },
});

export const usageHistoryRoute = createRoute({
  method: 'get',
  path: '/usage/history',
  tags: ['Account'],
  summary: 'Your last 30 days of use, against the daily limits',
  description:
    'Messages, tokens, web searches, speech and pictures for each UTC day of the last 30, ' +
    'oldest first and ending today, with zeros for days without use; and the daily limits. ' +
    'Today’s message cap is lower than the usual one while the free models run low.',
  security: BEARER,
  responses: {
    200: {
      description: 'The days and the limits.',
      content: { 'application/json': { schema: UsageHistorySchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const sessionsRoute = createRoute({
  method: 'get',
  path: '/sessions',
  tags: ['Account'],
  summary: 'Your signed-in devices',
  description:
    'Every device signed in to the account, this one first: when it signed in, when it was ' +
    'last active and how its browser describes itself. Addresses are not included. To sign ' +
    'the others out, call Supabase Auth: POST /auth/v1/logout?scope=others.',
  security: BEARER,
  responses: {
    200: {
      description: 'The devices.',
      content: { 'application/json': { schema: DeviceSessionListSchema } },
    },
    ...SIGNED_IN_ERRORS,
  },
});

export const TOO_MANY_ACCOUNT_CALLS_MESSAGE = 'Wait a minute, then try again.';
export const EXPORT_FAILED = 'Your data couldn’t be gathered right now. Try again.';
export const SIGN_IN_AGAIN_TO_DELETE =
  'To delete your account, sign in again first. Deleting needs a sign-in from the last ' +
  `${String(RECENT_SIGN_IN_MINUTES)} minutes.`;

/**
 * Per user, at most 3 data downloads or deletions a minute (ACCOUNT_LIMITER in wrangler.jsonc):
 * each is a heavy query. If the limiter can't be asked, the call goes ahead.
 */
async function checkAccountRate(env: Cloudflare.Env, userId: string, traceId: string) {
  let allowed: boolean;
  try {
    ({ success: allowed } = await env.ACCOUNT_LIMITER.limit({ key: userId }));
  } catch (error) {
    log('warn', 'account_rate_unchecked', { traceId, error: serializeError(error) });
    return;
  }
  if (!allowed) {
    log('info', 'account_rate_limited', { traceId });
    throw new AppError('rate_limited', TOO_MANY_ACCOUNT_CALLS_MESSAGE);
  }
}

export const SESSION_ENDED = 'Your session has ended. Sign in again.';

/** Days the Usage page shows. */
export const USAGE_HISTORY_DAYS = 30;

const UsageRowSchema = z.object({
  today: z.string(),
  days: z.array(
    z.object({
      day: z.string(),
      messages: z.number(),
      tokens: z.number(),
      web_searches: z.number(),
      speech_seconds: z.number(),
      pictures: z.number(),
    }),
  ),
  limits: z.object({
    messages: z.number(),
    messages_full: z.number(),
    web_searches: z.number(),
    speech_seconds: z.number(),
    pictures: z.number(),
  }),
});

function toUsageHistory(row: z.infer<typeof UsageRowSchema>, resetsAt: string): UsageHistory {
  return {
    today: row.today,
    resetsAt,
    days: row.days.map((day) => ({
      day: day.day,
      messages: day.messages,
      tokens: day.tokens,
      webSearches: day.web_searches,
      speechSeconds: day.speech_seconds,
      pictures: day.pictures,
    })),
    limits: {
      messages: row.limits.messages,
      messagesFull: row.limits.messages_full,
      webSearches: row.limits.web_searches,
      speechSeconds: row.limits.speech_seconds,
      pictures: row.limits.pictures,
    },
  };
}

const SessionRowSchema = z.object({
  id: z.uuid(),
  created_at: z.string(),
  last_active_at: z.string(),
  user_agent: z.string().nullable(),
  current: z.boolean(),
});

function toDeviceSession(row: z.infer<typeof SessionRowSchema>): DeviceSession {
  return {
    id: row.id,
    createdAt: new Date(row.created_at).toISOString(),
    lastActiveAt: new Date(row.last_active_at).toISOString(),
    userAgent: row.user_agent === '' ? null : row.user_agent,
    current: row.current,
  };
}

/** Whether the token's sign-in is recent enough to delete the account. */
function signedInRecently(signedInAt: Date | null, now: Date): boolean {
  if (signedInAt === null) return false;
  const age = now.getTime() - signedInAt.getTime();
  // A little allowance for clocks that differ; a sign-in "from the future" beyond it is refused.
  return age <= RECENT_SIGN_IN_MINUTES * 60_000 && age >= -60_000;
}

/** The next midnight UTC, when the daily count starts again. */
function nextUtcMidnight(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  ).toISOString();
}

/** /api/v1/me: the signed-in user's own account. Every route requires a valid token. */
export function meRoutes(auth: AuthOptions = {}): OpenAPIHono<AuthedEnv> {
  const app = new OpenAPIHono<AuthedEnv>({ defaultHook: validationHook });
  app.use('*', requireUser(auth));

  app.openapi(getMeRoute, async (c) => {
    const { user } = c.var;
    const db = userDb(c.env, user.accessToken);
    const [profile, preferences] = await Promise.all([
      db.from('profiles').select(PROFILE_COLUMNS).eq('id', user.id).maybeSingle(),
      db.from('user_preferences').select(PREFERENCE_COLUMNS).eq('user_id', user.id).maybeSingle(),
    ]);
    if (profile.error) throw dbFailure(profile.error, profile.status);
    if (preferences.error) throw dbFailure(preferences.error, preferences.status);
    // A still-valid token of a deleted account: treat it as signed out.
    if (!profile.data || !preferences.data) {
      throw new AppError('unauthorized', 'Sign in to continue.');
    }
    return c.json(toMe(profile.data, preferences.data, user.isAdmin), 200);
  });

  app.openapi(onboardingRoute, async (c) => {
    const { user, traceId } = c.var;
    const body = c.req.valid('json');

    // Typed as a string, but an unset secret is undefined at runtime.
    const secret: string | undefined = c.env.TURNSTILE_SECRET_KEY;
    if (!secret) throw new Error('Missing setting: TURNSTILE_SECRET_KEY must be set');
    let check;
    try {
      check = await verifyTurnstile(secret, {
        token: body.turnstileToken,
        action: ONBOARDING_TURNSTILE_ACTION,
        hostname: new URL(c.req.url).hostname,
        remoteIp: c.req.header('cf-connecting-ip'),
        allowTestKeys: c.var.environment !== 'production',
      });
    } catch (error) {
      log('error', 'turnstile_unavailable', { traceId, error: serializeError(error) });
      throw new AppError(
        'provider_unavailable',
        'The security check is temporarily unavailable. Please try again.',
        { cause: error },
      );
    }
    if (!check.ok) {
      log('warn', 'turnstile_rejected', { traceId, reason: check.reason });
      throw new AppError('forbidden', 'The security check failed. Please try it again.');
    }

    // The consent and memory choices are the user's own data: saved with their token, under RLS.
    const preferences = await userDb(c.env, user.accessToken)
      .from('user_preferences')
      .update({
        allow_training_providers: body.allowTrainingProviders,
        ...(body.memoryEnabled !== undefined && { memory_enabled: body.memoryEnabled }),
      })
      .eq('user_id', user.id)
      .select(PREFERENCE_COLUMNS)
      .single();
    if (preferences.error) throw dbFailure(preferences.error, preferences.status);

    // 18+ and terms are server-only columns: written with the secret key, after the check.
    const profile = await systemRepo(c.env).completeOnboarding(user.id, {
      termsVersion: body.termsVersion,
      displayName: body.displayName,
      timezone: body.timezone,
    });
    log('info', 'account_onboarded', { traceId, termsVersion: body.termsVersion });
    return c.json(toMe(profile, preferences.data, user.isAdmin), 200);
  });

  app.openapi(patchPreferencesRoute, async (c) => {
    const { user } = c.var;
    const patch = c.req.valid('json');
    if (patch.defaultModel !== undefined && !isModelChoice(c.env, patch.defaultModel)) {
      throw new AppError('bad_request', UNKNOWN_MODEL);
    }
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('user_preferences')
      .update(toPreferenceUpdate(patch))
      .eq('user_id', user.id)
      .select(PREFERENCE_COLUMNS)
      .single();
    if (error) throw dbFailure(error, status);
    return c.json(toPreferences(data), 200);
  });

  app.openapi(patchProfileRoute, async (c) => {
    const { user } = c.var;
    // Saved with the user's own token: the database lets them change only these columns.
    const { data, error, status } = await userDb(c.env, user.accessToken)
      .from('profiles')
      .update(toProfileUpdate(c.req.valid('json')))
      .eq('id', user.id)
      .select(PUBLIC_PROFILE_COLUMNS)
      .single();
    if (error) throw dbFailure(error, status);
    return c.json(toProfile(data), 200);
  });

  // Documented like the others, but served as raw bytes: the typed handler would want the
  // JSON parsed, which is what this route avoids.
  app.openAPIRegistry.registerPath(exportRoute);
  app.get(exportRoute.path, async (c) => {
    const { user, traceId } = c.var;
    await checkAccountRate(c.env, user.id, traceId);
    let upstream: Response;
    try {
      upstream = await exportMyData(c.env, user.accessToken);
    } catch (error) {
      throw new AppError('provider_unavailable', EXPORT_FAILED, { cause: error });
    }
    if (upstream.status === 401) {
      await upstream.body?.cancel();
      throw new AppError('unauthorized', 'Your session has expired. Sign in again.');
    }
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      throw new AppError('provider_unavailable', EXPORT_FAILED, {
        cause: new Error(`The export answered ${String(upstream.status)}`),
      });
    }
    log('info', 'account_exported', { traceId });
    const day = new Date().toISOString().slice(0, 10);
    // The database's JSON goes out as it came, without being parsed here.
    return new Response(upstream.body, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="nexus-ai-data-${day}.json"`,
        'cache-control': 'no-store',
      },
    });
  });

  app.openapi(deleteAccountRoute, async (c) => {
    const { user, traceId } = c.var;
    c.req.valid('json');
    if (!signedInRecently(user.signedInAt, new Date())) {
      throw new AppError('recent_sign_in_required', SIGN_IN_AGAIN_TO_DELETE);
    }
    await checkAccountRate(c.env, user.id, traceId);
    // The deletion runs with the API's own key, past the database's check that this session
    // is still signed in and passed its second factor, so ask for that check first.
    const {
      data: allowed,
      error,
      status,
    } = await userDb(c.env, user.accessToken).rpc('session_ok');
    if (error) throw dbFailure(error, status);
    if (!allowed) {
      log('info', 'auth_rejected', { traceId, reason: 'session_ended' });
      throw new AppError('unauthorized', SESSION_ENDED);
    }
    const files = await systemRepo(c.env).deleteAccount(user.id);
    log('info', 'account_deleted', {
      traceId,
      documentFiles: files.documents.length,
      pictureFiles: files.attachments.length,
    });
    // The account is gone; its files go now. Any left, the hourly cleanup deletes.
    try {
      await documentFiles(c.env).remove(files.documents);
      await attachmentFiles(c.env).remove(files.attachments);
    } catch (error) {
      log('warn', 'account_files_left', { traceId, error: serializeError(error) });
    }
    return c.body(null, 204);
  });

  app.openapi(sessionsRoute, async (c) => {
    const { user } = c.var;
    const { data, error, status } = await userDb(c.env, user.accessToken).rpc('my_sessions');
    if (error) throw dbFailure(error, status);
    const rows = z.array(SessionRowSchema).parse(data);
    return c.json({ sessions: rows.map(toDeviceSession) }, 200);
  });

  app.openapi(usageHistoryRoute, async (c) => {
    const { user, traceId } = c.var;
    const { available } = modelChoices(c.env);
    const { capacityLeft } = await modelHealth(c.env).snapshot(traceId, available, {
      probe: false,
    });
    const { data, error, status } = await userDb(c.env, user.accessToken).rpc('my_usage', {
      p_days: USAGE_HISTORY_DAYS,
      p_capacity_left: capacity({ capacityLeft }),
    });
    if (error) throw dbFailure(error, status);
    const history = toUsageHistory(UsageRowSchema.parse(data), nextUtcMidnight(new Date()));
    return c.json(history, 200);
  });

  app.openapi(usageRoute, async (c) => {
    const { user, traceId } = c.var;
    const { available } = modelChoices(c.env);
    const { capacityLeft } = await modelHealth(c.env).snapshot(traceId, available, {
      probe: false,
    });
    const now = new Date();
    const count = await turnRepo(userDb(c.env, user.accessToken)).dailyUsage({ capacityLeft });
    return c.json({ ...count, resetsAt: nextUtcMidnight(now) }, 200);
  });

  return app;
}
