import {
  createRemoteJWKSet,
  customFetch,
  errors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import { timed } from '../waits';

/** The verified caller of a request. */
export interface AuthUser {
  /** The user's id: the token's `sub`. */
  readonly id: string;
  /** The verified access token. Database calls forward it, so Row Level Security applies. */
  readonly accessToken: string;
  /** `app_metadata.role === 'admin'`. Only the secret key can change app_metadata. */
  readonly isAdmin: boolean;
  /**
   * When the person last proved who they are (signed in, or passed a second factor): the
   * latest time in the token's `amr` claim. A refreshed token keeps its session's times, so
   * this says how long ago they really signed in. Null when the token gives none.
   */
  readonly signedInAt: Date | null;
}

/** A token that must be refused. The reason goes to logs; responses stay generic. */
export class InvalidTokenError extends Error {
  override readonly name = 'InvalidTokenError';
  readonly reason: 'expired' | 'invalid';

  constructor(reason: 'expired' | 'invalid', options?: { cause?: unknown }) {
    super(`Access token ${reason}`, options);
    this.reason = reason;
  }
}

/**
 * A valid token from the first step of a two-factor sign-in: the account has an authenticator
 * app, and its code has not been entered in this session yet.
 */
export class SecondFactorRequiredError extends Error {
  override readonly name = 'SecondFactorRequiredError';

  constructor() {
    super('The second factor is still to come');
  }
}

/**
 * A valid token without the `mfa_enrolled` claim that our Auth hook adds
 * (custom_access_token_hook): the hook is not set up. Our fault, not the caller's, and every
 * token is refused until it is fixed, so two-factor sign-in can't be skipped.
 */
export class AuthHookMissingError extends Error {
  override readonly name = 'AuthHookMissingError';

  constructor() {
    super('Access tokens lack the mfa_enrolled claim: is the Auth hook enabled?');
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// jose errors that mean the key set could not be loaded: our outage, not a bad token.
const KEY_SET_FAILURES: ReadonlySet<string> = new Set([
  'ERR_JWKS_TIMEOUT',
  'ERR_JWKS_INVALID',
  'ERR_JOSE_GENERIC',
]);

const keySets = new Map<string, JWTVerifyGetKey>();

/**
 * The project's public signing keys (SECURITY §2), one cached set per isolate. jose keeps the
 * set for 10 minutes and refetches sooner, at most every 30 s, when a token names a key id it
 * has not seen, which is how a key rotation is picked up.
 */
export function projectKeySet(issuer: string): JWTVerifyGetKey {
  let keySet = keySets.get(issuer);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
      timeoutDuration: 3000,
      // Timed for the request's log line (waits.ts): a fetch here holds up the request.
      [customFetch]: (url, options) => timed('keys', () => fetch(url, options)),
    });
    keySets.set(issuer, keySet);
  }
  return keySet;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The latest `timestamp` (seconds) among Supabase's `amr` entries, e.g. `{ method: 'oauth' }`. */
function latestSignIn(amr: unknown): Date | null {
  if (!Array.isArray(amr)) return null;
  let latest = 0;
  for (const entry of amr) {
    if (!isRecord(entry)) continue;
    const { timestamp } = entry;
    if (typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > latest) {
      latest = timestamp;
    }
  }
  return latest > 0 ? new Date(latest * 1000) : null;
}

/**
 * Verifies a Supabase access token: ES256 signature from the project's keys, issuer, audience
 * and expiry, then the claims the API relies on. Throws InvalidTokenError for a token that
 * must be refused, SecondFactorRequiredError for one that still needs its second factor, and
 * AuthHookMissingError when tokens lack our hook's claim; any other error means the keys could
 * not be loaded.
 */
export async function verifyAccessToken(
  token: string,
  keys: JWTVerifyGetKey,
  issuer: string,
): Promise<AuthUser> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      algorithms: ['ES256'],
      issuer,
      audience: 'authenticated',
      requiredClaims: ['sub', 'exp'],
    }));
  } catch (error) {
    if (error instanceof errors.JWTExpired)
      throw new InvalidTokenError('expired', { cause: error });
    if (error instanceof errors.JOSEError && !KEY_SET_FAILURES.has(error.code)) {
      throw new InvalidTokenError('invalid', { cause: error });
    }
    throw error;
  }

  const { sub, role } = payload;
  // Anonymous sign-ins are disabled; refuse their tokens anyway, as they carry no identity.
  if (
    typeof sub !== 'string' ||
    !UUID.test(sub) ||
    role !== 'authenticated' ||
    payload.is_anonymous === true
  ) {
    throw new InvalidTokenError('invalid');
  }
  // Checked after the signature, so only a genuine token can report a missing hook.
  const { mfa_enrolled: mfaEnrolled, aal } = payload;
  if (typeof mfaEnrolled !== 'boolean') throw new AuthHookMissingError();
  if (mfaEnrolled && aal !== 'aal2') throw new SecondFactorRequiredError();
  const appMetadata = payload.app_metadata;
  return {
    id: sub.toLowerCase(),
    accessToken: token,
    isAdmin: isRecord(appMetadata) && appMetadata.role === 'admin',
    signedInAt: latestSignIn(payload.amr),
  };
}
