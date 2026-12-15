// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteAccount, DownloadData } from '@/components/settings/account-data';
import type * as ApiModule from '@/lib/api';
import { ApiError } from '@/lib/api';
import { accountJustDeleted, forgetAccountDeleted } from '@/lib/auth';

const api = vi.hoisted(() => ({ downloadMyData: vi.fn(), deleteMyAccount: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));
const files = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock('@/lib/save-file', () => files);
const signOut = vi.fn(() => Promise.resolve());
vi.mock('@/components/auth/auth-provider', () => ({ useAuth: () => ({ signOut }) }));

const refusal = (status: number, code: 'recent_sign_in_required' | 'rate_limited' | 'internal') =>
  new ApiError(status, { code, message: 'No.', traceId: 't'.repeat(32), retryable: false });

beforeEach(() => {
  forgetAccountDeleted();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DownloadData', () => {
  it('saves the file the server gathered, and says so', async () => {
    const blob = new Blob(['{}'], { type: 'application/json' });
    api.downloadMyData.mockResolvedValue({ blob, filename: 'nexus-ai-data-2026-12-15.json' });
    const announce = vi.fn();
    render(<DownloadData announce={announce} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(announce).toHaveBeenCalledWith('Gathering your data…');
    await waitFor(() => {
      expect(files.saveFile).toHaveBeenCalledWith(blob, 'nexus-ai-data-2026-12-15.json');
    });
    expect(announce).toHaveBeenLastCalledWith(
      'Your data is downloading as nexus-ai-data-2026-12-15.json.',
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Download' }).disabled).toBe(
      false,
    );
  });

  it('says when to try again', async () => {
    const announce = vi.fn();
    api.downloadMyData.mockRejectedValueOnce(refusal(429, 'rate_limited'));
    render(<DownloadData announce={announce} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith(
        'You’ve downloaded your data a few times just now. Wait a minute, then try again.',
      );
    });
    api.downloadMyData.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => {
      expect(announce).toHaveBeenLastCalledWith('Your data couldn’t be downloaded. Try again.');
    });
    expect(files.saveFile).not.toHaveBeenCalled();
  });
});

function formOf(element: HTMLElement): HTMLFormElement {
  const form = element.closest('form');
  if (!form) throw new Error('The box is not in a form');
  return form;
}

function openDialog() {
  render(<DeleteAccount />);
  fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
  return {
    dialog: screen.getByRole('alertdialog', { name: 'Delete your account?' }),
    confirm: screen.getByRole('textbox', { name: 'Type DELETE to confirm' }),
    deleteButton: () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Delete my account' }),
  };
}

describe('DeleteAccount', () => {
  it('deletes only once DELETE is typed, then signs out, noting it for the sign-in page', async () => {
    api.deleteMyAccount.mockResolvedValue(undefined);
    const { dialog, confirm, deleteButton } = openDialog();
    expect(dialog.textContent).toContain('This can’t be undone');
    expect(deleteButton().disabled).toBe(true);
    fireEvent.change(confirm, { target: { value: 'delete' } });
    expect(deleteButton().disabled).toBe(true);
    fireEvent.change(confirm, { target: { value: ' DELETE ' } });
    expect(deleteButton().disabled).toBe(false);

    fireEvent.click(deleteButton());
    await waitFor(() => {
      expect(signOut).toHaveBeenCalled();
    });
    expect(api.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(accountJustDeleted()).toBe(true);
  });

  it('deletes with Enter in the box, once confirmed, and not before', async () => {
    api.deleteMyAccount.mockResolvedValue(undefined);
    const { confirm } = openDialog();
    fireEvent.submit(formOf(confirm));
    expect(api.deleteMyAccount).not.toHaveBeenCalled();
    fireEvent.change(confirm, { target: { value: 'DELETE' } });
    fireEvent.submit(formOf(confirm));
    await waitFor(() => {
      expect(api.deleteMyAccount).toHaveBeenCalledTimes(1);
    });
  });

  it('asks for a new sign-in when the server wants a recent one, and deletes nothing', async () => {
    api.deleteMyAccount.mockRejectedValue(refusal(403, 'recent_sign_in_required'));
    const { confirm, deleteButton } = openDialog();
    fireEvent.change(confirm, { target: { value: 'DELETE' } });
    fireEvent.click(deleteButton());

    expect((await screen.findByRole('alert')).textContent).toContain(
      'needs a sign-in from the last 15 minutes',
    );
    expect(signOut).not.toHaveBeenCalled();
    expect(accountJustDeleted()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(accountJustDeleted()).toBe(false);
  });

  it('says nothing was lost when deleting fails, and lets them try again', async () => {
    api.deleteMyAccount.mockRejectedValueOnce(refusal(500, 'internal'));
    const { confirm, deleteButton } = openDialog();
    fireEvent.change(confirm, { target: { value: 'DELETE' } });
    fireEvent.click(deleteButton());
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your account couldn’t be deleted. Nothing was lost; try again.',
    );
    expect(deleteButton().disabled).toBe(false);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('starts empty each time it opens', () => {
    const { confirm } = openDialog();
    fireEvent.change(confirm, { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(
      screen.getByRole<HTMLInputElement>('textbox', { name: 'Type DELETE to confirm' }).value,
    ).toBe('');
  });
});
