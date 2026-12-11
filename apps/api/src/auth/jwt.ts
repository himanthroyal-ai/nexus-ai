import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

/** The verified caller of a request. */
export interface AuthUser {
  /** The user's id: the token's `sub`. */
  readonly id: string;
  /** The verified access token. Database calls forward it, so Row Level Security applies. */
  readonly accessToken: string;
  /** `app_metadata.role === 'admin'`. Only the secret key can change app_metadata. */
  readonly isAdmin: boolean;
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
    });
    keySets.set(issuer, keySet);
  }
  return keySet;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Verifies a Supabase access token: ES256 signature from the project's keys, issuer, audience
 * and expiry, then the claims the API relies on. Throws InvalidTokenError for a token that
 * must be refused; any other error means the keys could not be loaded.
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
  const appMetadata = payload.app_metadata;
  return {
    id: sub.toLowerCase(),
    accessToken: token,
    isAdmin: isRecord(appMetadata) && appMetadata.role === 'admin',
  };
}
