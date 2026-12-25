// @vitest-environment happy-dom
import type { DeviceSession } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevicesSetting, TwoFactorSetting } from '@/components/settings/security-section';
import type * as ApiModule from '@/lib/api';
import type * as TwoFactorModule from '@/lib/two-factor';

const api = vi.hoisted(() => ({ fetchDevices: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));
const twoFactor = vi.hoisted(() => ({
  verifiedAuthenticator: vi.fn(),
  startAuthenticatorSetup: vi.fn(),
  cancelAuthenticatorSetup: vi.fn(),
  verifyCode: vi.fn(),
  removeAuthenticator: vi.fn(),
  signOutOtherDevices: vi.fn(),
}));
vi.mock('@/lib/two-factor', async (importOriginal) => ({
  ...(await importOriginal<typeof TwoFactorModule>()),
  ...twoFactor,
}));

const SETUP = {
  factorId: 'f-new',
  qrCode: 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E',
  secret: 'JBSWY3DPEHPK3PXP',
};

const announce = vi.fn();

beforeEach(() => {
  twoFactor.cancelAuthenticatorSetup.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const codeBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: /6-digit code/ });

describe('TwoFactorSetting', () => {
  it('sets up an authenticator app: QR code, key, then a code', async () => {
    twoFactor.verifiedAuthenticator.mockResolvedValue(null);
    twoFactor.startAuthenticatorSetup.mockResolvedValue(SETUP);
    twoFactor.verifyCode.mockResolvedValueOnce('wrong_code').mockResolvedValueOnce('ok');
    render(<TwoFactorSetting announce={announce} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    const qr = await screen.findByRole<HTMLImageElement>('img', { name: /QR code/ });
    expect(qr.getAttribute('src')).toBe(SETUP.qrCode);
    expect(screen.getByLabelText('Setup key').textContent).toBe(SETUP.secret);

    // Not six digits: said at once, and nothing is sent.
    fireEvent.change(codeBox(), { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/6 digits/);
    expect(twoFactor.verifyCode).not.toHaveBeenCalled();
    expect(codeBox().getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(codeBox(), { target: { value: '123 456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(/didn’t work/);
    });
    expect(twoFactor.verifyCode).toHaveBeenLastCalledWith('f-new', '123456');
    expect(codeBox().value).toBe('');

    fireEvent.change(codeBox(), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(/^Two-factor sign-in is on/));
    });
    expect(screen.getByText('On')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeTruthy();
  });

  it('drops a setup the user cancels', async () => {
    twoFactor.verifiedAuthenticator.mockResolvedValue(null);
    twoFactor.startAuthenticatorSetup.mockResolvedValue(SETUP);
    render(<TwoFactorSetting announce={announce} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(twoFactor.cancelAuthenticatorSetup).toHaveBeenCalledWith('f-new');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy();
  });

  it('says when a setup can’t start', async () => {
    twoFactor.verifiedAuthenticator.mockResolvedValue(null);
    twoFactor.startAuthenticatorSetup.mockRejectedValue(new Error('offline'));
    render(<TwoFactorSetting announce={announce} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(/couldn’t be set up/));
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Turn on' }).disabled).toBe(false);
  });

  it('turns it off after asking, and keeps it on if that fails', async () => {
    twoFactor.verifiedAuthenticator.mockResolvedValue({ id: 'f-app' });
    twoFactor.removeAuthenticator
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined);
    render(<TwoFactorSetting announce={announce} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn off two-factor sign-in?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/couldn’t be turned/);
    expect(twoFactor.removeAuthenticator).toHaveBeenCalledWith('f-app');
    // Still on: nothing says otherwise.
    expect(announce).not.toHaveBeenCalled();
    expect(screen.getByText('On')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(announce).toHaveBeenLastCalledWith('Two-factor sign-in is off.');
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy();
  });

  it('offers to check again when it can’t tell', async () => {
    twoFactor.verifiedAuthenticator
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(null);
    render(<TwoFactorSetting announce={announce} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn’t check/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeTruthy();
  });
});

const device = (id: string, current: boolean, userAgent: string | null): DeviceSession => ({
  id,
  createdAt: '2026-12-10T10:00:00.000Z',
  lastActiveAt: '2026-12-14T10:00:00.000Z',
  userAgent,
  current,
});
const WINDOWS_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36';
const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';

describe('DevicesSetting', () => {
  it('lists the devices, this one marked, and signs the others out', async () => {
    api.fetchDevices
      .mockResolvedValueOnce([
        device('d1', true, WINDOWS_CHROME),
        device('d2', false, IPHONE_SAFARI),
        device('d3', false, null),
      ])
      .mockResolvedValueOnce([device('d1', true, WINDOWS_CHROME)]);
    twoFactor.signOutOtherDevices.mockResolvedValue(undefined);
    render(<DevicesSetting announce={announce} />);

    const list = await screen.findByRole('list', { name: 'Signed-in devices' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Chrome on Windows This deviceActive now$/),
      expect.stringMatching(/^Safari on iPhoneActive /),
      expect.stringMatching(/^Unknown deviceActive /),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of other devices' }));
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith('Signed out of 2 other devices.');
    });
    expect(twoFactor.signOutOtherDevices).toHaveBeenCalledTimes(1);
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Sign out of other devices' }).disabled,
    ).toBe(true);
  });

  it('says one device in the singular, and when signing out fails', async () => {
    api.fetchDevices.mockResolvedValue([
      device('d1', true, WINDOWS_CHROME),
      device('d2', false, IPHONE_SAFARI),
    ]);
    twoFactor.signOutOtherDevices
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined);
    render(<DevicesSetting announce={announce} />);
    const button = await screen.findByRole('button', { name: 'Sign out of other devices' });
    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(button);
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith(
        'Your other devices couldn’t be signed out. Try again.',
      );
    });
    fireEvent.click(button);
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith('Signed out of 1 other device.');
    });
  });

  it('offers to load them again', async () => {
    api.fetchDevices
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([device('d1', true, WINDOWS_CHROME)]);
    render(<DevicesSetting announce={announce} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn’t be loaded/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Chrome on Windows')).toBeTruthy();
  });
});
