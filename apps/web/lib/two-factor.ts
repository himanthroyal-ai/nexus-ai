import { isAuthApiError } from '@supabase/auth-js';
import { z } from 'zod';
import { authClient } from './auth';

/**
 * Two-factor sign-in with an authenticator app (Supabase Auth's TOTP, free on every plan).
 * Supabase keeps the factor and checks the codes; the API and the database refuse a session
 * that hasn't passed its second factor (SECURITY §2), so the screens here only guide the user.
 */

/** What the app shows in the authenticator, next to the account's email. */
export const AUTHENTICATOR_ISSUER = 'NEXUS AI';

const TokenClaimsSchema = z.object({
  aal: z.string().optional(),
  mfa_enrolled: z.boolean().optional(),
});

function decodeClaims(accessToken: string): z.infer<typeof TokenClaimsSchema> | null {
  const payload = accessToken.split('.')[1];
  if (!payload) return null;
  try {
    const base64 = payload.replaceAll('-', '+').replaceAll('_', '/');
    const json: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    const parsed = TokenClaimsSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Whether this session still needs the code from the authenticator app: the account has one
 * (our Auth hook's `mfa_enrolled` claim) and the session hasn't passed it (`aal2`). The same
 * rule as the API's; the token was signed by Supabase, and the API checks the signature.
 */
export function needsSecondFactor(accessToken: string): boolean {
  const claims = decodeClaims(accessToken);
  return claims?.mfa_enrolled === true && claims.aal !== 'aal2';
}

/** The account's authenticator app once it is set up (a verified TOTP factor), or null. */
export async function verifiedAuthenticator(): Promise<{ id: string } | null> {
  const { data, error } = await authClient().mfa.listFactors();
  if (error) throw error;
  const factor = data.all.find((f) => f.factor_type === 'totp' && f.status === 'verified');
  return factor ? { id: factor.id } : null;
}

export interface AuthenticatorSetup {
  factorId: string;
  /** The QR code, as an image address (an SVG data: URL), for <img src>. */
  qrCode: string;
  /** The same key as text, for typing in, or for keeping somewhere safe. */
  secret: string;
}

/**
 * An SVG as an image address. Supabase may send the markup itself; shown as an image, any
 * script in it can't run, unlike markup put in the page.
 */
export function svgImageUrl(svg: string): string {
  return svg.startsWith('data:image/svg+xml')
    ? svg
    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Starts setting up an authenticator app. A setup left unfinished earlier is removed first:
 * it would otherwise stay as an unverified factor, which asks nothing at sign-in.
 */
export async function startAuthenticatorSetup(): Promise<AuthenticatorSetup> {
  const client = authClient();
  const { data: factors, error: listError } = await client.mfa.listFactors();
  if (listError) throw listError;
  for (const stale of factors.all) {
    if (stale.factor_type === 'totp' && stale.status === 'unverified') {
      const { error } = await client.mfa.unenroll({ factorId: stale.id });
      if (error) throw error;
    }
  }
  const { data, error } = await client.mfa.enroll({
    factorType: 'totp',
    issuer: AUTHENTICATOR_ISSUER,
  });
  if (error) throw error;
  return { factorId: data.id, qrCode: svgImageUrl(data.totp.qr_code), secret: data.totp.secret };
}

/** Drops a setup the user cancelled. Best effort: the next setup removes it anyway. */
export async function cancelAuthenticatorSetup(factorId: string): Promise<void> {
  await authClient()
    .mfa.unenroll({ factorId })
    .catch(() => undefined);
}

export type CodeOutcome = 'ok' | 'wrong_code' | 'too_many_tries' | 'failed';

/** Six digits, as authenticator apps show them; spaces people type are ignored. */
export function cleanCode(typed: string): string | null {
  const code = typed.replaceAll(/\s/g, '');
  return /^\d{6}$/.test(code) ? code : null;
}

/**
 * Checks a code against a factor. On success Supabase raises this session to aal2 (the auth
 * provider hears of the new session). Turning the app on and signing in both end here.
 */
export async function verifyCode(factorId: string, code: string): Promise<CodeOutcome> {
  const { error } = await authClient().mfa.challengeAndVerify({ factorId, code });
  if (!error) return 'ok';
  if (isAuthApiError(error)) {
    if (error.status === 429) return 'too_many_tries';
    if (error.status === 422 || error.status === 400) return 'wrong_code';
  }
  return 'failed';
}

/** At sign-in: the code from the account's authenticator app. */
export async function verifySignInCode(code: string): Promise<CodeOutcome> {
  let factor: { id: string } | null;
  try {
    factor = await verifiedAuthenticator();
  } catch {
    return 'failed';
  }
  if (!factor) return 'failed';
  return verifyCode(factor.id, code);
}

/**
 * Turns two-factor sign-in off (Supabase allows this only to a session that passed it), then
 * refreshes the session, so its token no longer says a second factor is set up.
 */
export async function removeAuthenticator(factorId: string): Promise<void> {
  const client = authClient();
  const { error } = await client.mfa.unenroll({ factorId });
  if (error) throw error;
  await client.refreshSession();
}

/** Signs out every other device: Supabase ends their sessions, and their tokens stop working. */
export async function signOutOtherDevices(): Promise<void> {
  const { error } = await authClient().signOut({ scope: 'others' });
  if (error) throw error;
}
