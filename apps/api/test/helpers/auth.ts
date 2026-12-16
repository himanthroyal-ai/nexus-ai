import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
  type JWTVerifyGetKey,
} from 'jose';
import { vi } from 'vitest';

/** Matches the SUPABASE_URL binding in vitest.config.ts. */
export const PROJECT_URL = 'https://project.supabase.test';
export const ISSUER = `${PROJECT_URL}/auth/v1`;
export const USER_ID = '11111111-1111-4111-8111-111111111111';
export const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const KEY_ID = 'test-key';

export interface TestKeys {
  /** The key set the API verifies against (stands in for the project's JWKS). */
  keySet: JWTVerifyGetKey;
  /** The same key as the project's JWKS endpoint serves it. */
  jwks: { keys: JWK[] };
  privateKey: CryptoKey;
  /** A key the API does not trust. */
  strangerKey: CryptoKey;
}

export async function createTestKeys(): Promise<TestKeys> {
  const trusted = await generateKeyPair('ES256', { extractable: true });
  const stranger = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(trusted.publicKey)), kid: KEY_ID, alg: 'ES256', use: 'sig' };
  return {
    keySet: createLocalJWKSet({ keys: [jwk] }),
    jwks: { keys: [jwk] },
    privateKey: trusted.privateKey,
    strangerKey: stranger.privateKey,
  };
}

export interface TokenOptions {
  claims?: Record<string, unknown>;
  sub?: string;
  issuer?: string;
  audience?: string;
  /** Seconds since the epoch, or a jose time span such as '1h'. */
  expiresAt?: number | string;
  key?: CryptoKey;
  kid?: string;
}

/** An access token shaped like Supabase Auth's, signed with the test key by default. */
export function signToken(keys: TestKeys, options: TokenOptions = {}): Promise<string> {
  return new SignJWT({
    role: 'authenticated',
    is_anonymous: false,
    app_metadata: { provider: 'github', providers: ['github'] },
    user_metadata: {},
    session_id: SESSION_ID,
    aal: 'aal1',
    // Added by our Auth hook (custom_access_token_hook).
    mfa_enrolled: false,
    ...options.claims,
  })
    .setProtectedHeader({ alg: 'ES256', kid: options.kid ?? KEY_ID, typ: 'JWT' })
    .setSubject(options.sub ?? USER_ID)
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? '1h')
    .sign(options.key ?? keys.privateKey);
}

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
  /** The caller's abort signal, for answers that should end when the call is aborted. */
  signal: AbortSignal | undefined;
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>;

/**
 * Replaces fetch for one test: every outgoing request is recorded and answered by `respond`
 * (an unexpected request fails the test with a 599).
 */
export function interceptFetch(respond: Responder): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    // Form posts (Turnstile's siteverify) are recorded as JSON of their text fields.
    const isForm = request.headers.get('content-type')?.startsWith('multipart/form-data');
    const body = isForm
      ? JSON.stringify(Object.fromEntries((await request.formData()).entries()))
      : await request.text();
    const recorded: RecordedRequest = {
      method: request.method,
      url: new URL(request.url),
      headers: request.headers,
      body,
      signal: init?.signal ?? undefined,
    };
    requests.push(recorded);
    return respond(recorded);
  });
  return requests;
}

export function json(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

export const unexpected = (request: RecordedRequest): Response =>
  new Response(`Unexpected ${request.method} ${request.url.href}`, { status: 599 });
