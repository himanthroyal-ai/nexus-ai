// @vitest-environment happy-dom
import type { Session } from '@supabase/auth-js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/components/auth/auth-provider';
import { SecondFactorPanel } from '@/components/auth/second-factor-panel';
import { storedProject, storeProject } from '@/lib/project-choice';
import type * as TwoFactorModule from '@/lib/two-factor';

type Listener = (event: string, session: Session | null) => void;
const auth = vi.hoisted(() => {
  const listeners = new Set<Listener>();
  return {
    listeners,
    client: {
      onAuthStateChange: (listener: Listener) => {
        listeners.add(listener);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                listeners.delete(listener);
              },
            },
          },
        };
      },
      signOut: vi.fn(() => Promise.resolve({ error: null })),
    },
  };
});
vi.mock('@/lib/auth', () => ({ authClient: () => auth.client }));
vi.mock('@/lib/config', () => ({ AUTH_CONFIGURED: true }));
vi.mock('@/lib/documents/file-cache', () => ({ forgetDocumentFiles: () => Promise.resolve() }));
vi.mock('@/lib/images/file-cache', () => ({ forgetPictureFiles: () => Promise.resolve() }));
const api = vi.hoisted(() => ({ fetchMe: vi.fn() }));
vi.mock('@/lib/api', () => api);
const twoFactor = vi.hoisted(() => ({ verifySignInCode: vi.fn() }));
vi.mock('@/lib/two-factor', async (importOriginal) => ({
  ...(await importOriginal<typeof TwoFactorModule>()),
  ...twoFactor,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  auth.listeners.clear();
});

function token(claims: Record<string, unknown>): string {
  const part = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('=', '');
  return `${part({ alg: 'ES256' })}.${part(claims)}.signature`;
}

function session(claims: Record<string, unknown>): Session {
  return {
    access_token: token(claims),
    user: { id: 'u1', email: 'ada@example.com' },
  } as unknown as Session;
}

function emit(event: string, value: Session | null) {
  act(() => {
    for (const listener of auth.listeners) listener(event, value);
  });
}

function Status() {
  const { state } = useAuth();
  return <p data-testid="status">{state.status}</p>;
}

describe('AuthProvider and the second factor', () => {
  it('loads nothing until the code is entered, then carries on', async () => {
    api.fetchMe.mockReturnValue(new Promise(() => undefined));
    render(
      <AuthProvider>
        <Status />
      </AuthProvider>,
    );

    emit('INITIAL_SESSION', session({ mfa_enrolled: true, aal: 'aal1' }));
    expect(screen.getByTestId('status').textContent).toBe('second_factor');
    expect(api.fetchMe).not.toHaveBeenCalled();

    emit('MFA_CHALLENGE_VERIFIED', session({ mfa_enrolled: true, aal: 'aal2' }));
    expect(screen.getByTestId('status').textContent).toBe('signed_in');
    await waitFor(() => {
      expect(api.fetchMe).toHaveBeenCalledTimes(1);
    });
  });

  it('asks for the code when a refreshed token says another device turned it on', () => {
    api.fetchMe.mockReturnValue(new Promise(() => undefined));
    render(
      <AuthProvider>
        <Status />
      </AuthProvider>,
    );
    emit('INITIAL_SESSION', session({ mfa_enrolled: false, aal: 'aal1' }));
    expect(screen.getByTestId('status').textContent).toBe('signed_in');
    emit('TOKEN_REFRESHED', session({ mfa_enrolled: true, aal: 'aal1' }));
    expect(screen.getByTestId('status').textContent).toBe('second_factor');
  });
});

describe('AuthProvider and what this browser keeps', () => {
  it('forgets the project chosen last when the account signs out, not before', () => {
    api.fetchMe.mockReturnValue(new Promise(() => undefined));
    render(
      <AuthProvider>
        <Status />
      </AuthProvider>,
    );
    emit('INITIAL_SESSION', session({ mfa_enrolled: false, aal: 'aal1' }));
    storeProject('0b6a3c1e-8f2d-4c5b-9a7e-1d2c3b4a5f60');
    emit('TOKEN_REFRESHED', session({ mfa_enrolled: false, aal: 'aal1' }));
    expect(storedProject()).toBe('0b6a3c1e-8f2d-4c5b-9a7e-1d2c3b4a5f60');

    emit('SIGNED_OUT', null);
    expect(screen.getByTestId('status').textContent).toBe('signed_out');
    expect(localStorage.getItem('nexus-project')).toBeNull();
  });
});

function renderPanel() {
  render(
    <AuthProvider>
      <SecondFactorPanel />
    </AuthProvider>,
  );
  emit('INITIAL_SESSION', session({ mfa_enrolled: true, aal: 'aal1' }));
}

const codeBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: '6-digit code' });

describe('SecondFactorPanel', () => {
  it('names the account and checks the code', async () => {
    twoFactor.verifySignInCode.mockResolvedValue('ok');
    renderPanel();
    expect(screen.getByText(/Two-factor sign-in is on for ada@example\.com/)).toBeTruthy();
    expect(codeBox().getAttribute('autocomplete')).toBe('one-time-code');
    expect(codeBox().getAttribute('inputmode')).toBe('numeric');

    fireEvent.change(codeBox(), { target: { value: '123 456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(twoFactor.verifySignInCode).toHaveBeenCalledWith('123456');
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['wrong_code', /didn’t work/],
    ['too_many_tries', /Wait a minute/],
    ['failed', /couldn’t be checked/],
  ] as const)('says what went wrong (%s) and clears the code', async (outcome, message) => {
    twoFactor.verifySignInCode.mockResolvedValue(outcome);
    renderPanel();
    fireEvent.change(codeBox(), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
    expect(codeBox().value).toBe('');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' }).disabled).toBe(
      false,
    );
  });

  it('checks the code is six digits before sending it', async () => {
    renderPanel();
    fireEvent.change(codeBox(), { target: { value: '12a456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/6 digits/);
    expect(twoFactor.verifySignInCode).not.toHaveBeenCalled();
  });

  it('lets the person use another account', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Use another account' }));
    expect(auth.client.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});
