import { AuthApiError, AuthRetryableFetchError } from '@supabase/auth-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTHENTICATOR_ISSUER,
  cleanCode,
  needsSecondFactor,
  removeAuthenticator,
  signOutOtherDevices,
  startAuthenticatorSetup,
  svgImageUrl,
  verifiedAuthenticator,
  verifyCode,
  verifySignInCode,
  type CodeOutcome,
} from '@/lib/two-factor';

// Stands in for the Supabase Auth client: the MFA calls and the session calls used here.
const auth = vi.hoisted(() => ({
  mfa: {
    listFactors: vi.fn(),
    enroll: vi.fn(),
    unenroll: vi.fn(),
    challengeAndVerify: vi.fn(),
  },
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ authClient: () => auth }));

/** A token with these claims; only its middle part is read here, the API checks the rest. */
function token(claims: Record<string, unknown>): string {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('=', '');
  return `${part({ alg: 'ES256' })}.${part({ sub: 'u1', ...claims })}.signature`;
}

const factor = (id: string, status: 'verified' | 'unverified', type = 'totp') => ({
  id,
  status,
  factor_type: type,
  created_at: '2026-12-15T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
});
const factors = (...all: ReturnType<typeof factor>[]) => ({ data: { all }, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  auth.mfa.unenroll.mockResolvedValue({ data: {}, error: null });
});

describe('needsSecondFactor', () => {
  it.each([
    ['an account with an app, before the code', { mfa_enrolled: true, aal: 'aal1' }, true],
    ['one naming no level', { mfa_enrolled: true }, true],
    ['after the code', { mfa_enrolled: true, aal: 'aal2' }, false],
    ['an account without an app', { mfa_enrolled: false, aal: 'aal1' }, false],
    ['a token without our hook’s claim (the API refuses it anyway)', { aal: 'aal1' }, false],
  ])('%s', (_name, claims, expected) => {
    expect(needsSecondFactor(token(claims))).toBe(expected);
  });

  it('reads base64url, as JWTs are written', () => {
    // "?>" encodes to "Pz4" in base64url; the decoder must turn - and _ back.
    const claims = { mfa_enrolled: true, aal: 'aal1', note: '???>>>' };
    const urlSafe = token(claims).replaceAll('+', '-').replaceAll('/', '_');
    expect(needsSecondFactor(urlSafe)).toBe(true);
  });

  it.each(['', 'not-a-token', 'a.%%%.c', `a.${btoa('[1,2]')}.c`])(
    'treats a malformed token (%s) as asking nothing; the API decides',
    (value) => {
      expect(needsSecondFactor(value)).toBe(false);
    },
  );
});

describe('svgImageUrl', () => {
  it('turns SVG markup into an image address, so nothing in it runs in the page', () => {
    const url = svgImageUrl('<svg><script>alert(1)</script></svg>');
    expect(url).toBe(
      'data:image/svg+xml;charset=utf-8,%3Csvg%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E%3C%2Fsvg%3E',
    );
  });

  it('keeps an image address it is already given', () => {
    expect(svgImageUrl('data:image/svg+xml;utf-8,<svg/>')).toBe('data:image/svg+xml;utf-8,<svg/>');
  });
});

describe('cleanCode', () => {
  it.each([
    ['123456', '123456'],
    ['123 456', '123456'],
    [' 123456\n', '123456'],
    ['12345', null],
    ['1234567', null],
    ['12345a', null],
    ['', null],
  ])('%j → %j', (typed, expected) => {
    expect(cleanCode(typed)).toBe(expected);
  });
});

describe('the authenticator app', () => {
  it('finds a verified authenticator only', async () => {
    auth.mfa.listFactors.mockResolvedValue(
      factors(factor('f-new', 'unverified'), factor('f-phone', 'verified', 'phone')),
    );
    expect(await verifiedAuthenticator()).toBeNull();
    auth.mfa.listFactors.mockResolvedValue(
      factors(factor('f-new', 'unverified'), factor('f-app', 'verified')),
    );
    expect(await verifiedAuthenticator()).toEqual({ id: 'f-app' });
  });

  it('removes an unfinished setup before starting a new one', async () => {
    auth.mfa.listFactors.mockResolvedValue(
      factors(factor('f-old', 'unverified'), factor('f-phone', 'unverified', 'phone')),
    );
    auth.mfa.enroll.mockResolvedValue({
      data: { id: 'f-new', totp: { qr_code: '<svg/>', secret: 'JBSWY3DPEHPK3PXP', uri: 'x' } },
      error: null,
    });

    const setup = await startAuthenticatorSetup();

    expect(auth.mfa.unenroll.mock.calls).toEqual([[{ factorId: 'f-old' }]]);
    expect(auth.mfa.enroll).toHaveBeenCalledWith({
      factorType: 'totp',
      issuer: AUTHENTICATOR_ISSUER,
    });
    expect(setup).toEqual({
      factorId: 'f-new',
      qrCode: 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E',
      secret: 'JBSWY3DPEHPK3PXP',
    });
  });

  it('starts nothing when the old setup can’t be removed', async () => {
    auth.mfa.listFactors.mockResolvedValue(factors(factor('f-old', 'unverified')));
    auth.mfa.unenroll.mockResolvedValue({ data: null, error: new Error('offline') });
    await expect(startAuthenticatorSetup()).rejects.toThrow('offline');
    expect(auth.mfa.enroll).not.toHaveBeenCalled();
  });

  const answers: [string, { data: unknown; error: Error | null }, CodeOutcome][] = [
    ['accepted', { data: {}, error: null }, 'ok'],
    [
      'refused',
      { data: null, error: new AuthApiError('Invalid TOTP code', 422, 'x') },
      'wrong_code',
    ],
    ['malformed', { data: null, error: new AuthApiError('Bad code', 400, 'x') }, 'wrong_code'],
    [
      'rate limited',
      { data: null, error: new AuthApiError('Slow down', 429, 'x') },
      'too_many_tries',
    ],
    ['offline', { data: null, error: new AuthRetryableFetchError('Failed', 0) }, 'failed'],
    ['a server error', { data: null, error: new AuthApiError('Oops', 500, 'x') }, 'failed'],
  ];
  it.each(answers)('reports a code %s', async (_name, answer, outcome) => {
    auth.mfa.challengeAndVerify.mockResolvedValue(answer);
    expect(await verifyCode('f-app', '123456')).toBe(outcome);
    expect(auth.mfa.challengeAndVerify).toHaveBeenCalledWith({
      factorId: 'f-app',
      code: '123456',
    });
  });

  it('checks a sign-in code against the account’s app', async () => {
    auth.mfa.listFactors.mockResolvedValue(factors(factor('f-app', 'verified')));
    auth.mfa.challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    expect(await verifySignInCode('654321')).toBe('ok');
    expect(auth.mfa.challengeAndVerify).toHaveBeenCalledWith({
      factorId: 'f-app',
      code: '654321',
    });
  });

  it('can’t check a sign-in code without an app, or while offline', async () => {
    auth.mfa.listFactors.mockResolvedValue(factors());
    expect(await verifySignInCode('654321')).toBe('failed');
    auth.mfa.listFactors.mockResolvedValue({ data: null, error: new Error('offline') });
    expect(await verifySignInCode('654321')).toBe('failed');
    expect(auth.mfa.challengeAndVerify).not.toHaveBeenCalled();
  });

  it('turns it off, then refreshes the session so the token says so', async () => {
    auth.refreshSession.mockResolvedValue({ data: {}, error: null });
    await removeAuthenticator('f-app');
    expect(auth.mfa.unenroll).toHaveBeenCalledWith({ factorId: 'f-app' });
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the session when turning it off fails', async () => {
    auth.mfa.unenroll.mockResolvedValue({ data: null, error: new Error('insufficient_aal') });
    await expect(removeAuthenticator('f-app')).rejects.toThrow('insufficient_aal');
    expect(auth.refreshSession).not.toHaveBeenCalled();
  });
});

describe('signOutOtherDevices', () => {
  it('ends the other sessions only', async () => {
    auth.signOut.mockResolvedValue({ error: null });
    await signOutOtherDevices();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'others' });
  });

  it('says when it failed', async () => {
    auth.signOut.mockResolvedValue({ error: new Error('offline') });
    await expect(signOutOtherDevices()).rejects.toThrow('offline');
  });
});
