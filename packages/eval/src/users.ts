import { TERMS_VERSION } from '@nexus/shared';
import { z } from 'zod';

/**
 * Test users on the local Supabase stack, for the evaluations that run against the app: created
 * confirmed through the Auth admin API with the local secret key, signed in, marked onboarded,
 * and deleted again afterwards. The keys come from apps/api/.dev.vars and are never printed.
 */
export interface LocalSupabase {
  readonly url: string;
  readonly publishableKey: string;
  readonly secretKey: string;
}

export interface EvalUser {
  readonly id: string;
  /** The access token, for the API's Authorization header. */
  readonly token: string;
}

const CreatedSchema = z.object({ id: z.uuid() });
const SessionSchema = z.object({ access_token: z.string().min(1) });

/** Creates a user with a random password, signs them in and marks them onboarded. */
export async function createEvalUser(supabase: LocalSupabase, label: string): Promise<EvalUser> {
  const auth = (path: string, key: string, body: unknown) =>
    fetch(`${supabase.url}/auth/v1${path}`, {
      method: 'POST',
      headers: { apikey: key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const email = `eval-${label}-${crypto.randomUUID()}@example.test`;
  const password = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const created = await auth('/admin/users', supabase.secretKey, {
    email,
    password,
    email_confirm: true,
  });
  if (!created.ok) throw new Error(`Could not create a test user: ${String(created.status)}`);
  const { id } = CreatedSchema.parse(await created.json());
  const user = { id, token: '' };
  try {
    const signedIn = await auth('/token?grant_type=password', supabase.publishableKey, {
      email,
      password,
    });
    if (!signedIn.ok) throw new Error(`Could not sign in: ${String(signedIn.status)}`);
    const token = SessionSchema.parse(await signedIn.json()).access_token;
    const onboarded = await fetch(`${supabase.url}/rest/v1/rpc/complete_onboarding`, {
      method: 'POST',
      headers: { apikey: supabase.secretKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        p_owner_id: id,
        p_terms_version: TERMS_VERSION,
        p_display_name: null,
        p_timezone: 'UTC',
      }),
    });
    if (!onboarded.ok) throw new Error(`Could not onboard: ${String(onboarded.status)}`);
    return { id, token };
  } catch (error) {
    await deleteEvalUser(supabase, user);
    throw error;
  }
}

/** Deletes the user, and with them everything they own in the database. */
export async function deleteEvalUser(
  supabase: LocalSupabase,
  user: Pick<EvalUser, 'id'>,
): Promise<void> {
  const response = await fetch(`${supabase.url}/auth/v1/admin/users/${user.id}`, {
    method: 'DELETE',
    headers: { apikey: supabase.secretKey },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not delete a test user: ${String(response.status)}`);
  }
}
