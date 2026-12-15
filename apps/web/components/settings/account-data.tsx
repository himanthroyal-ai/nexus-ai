'use client';

import { DELETE_ACCOUNT_CONFIRMATION, RECENT_SIGN_IN_MINUTES } from '@nexus/shared';
import { DownloadIcon, Trash2Icon } from 'lucide-react';
import { useId, useState } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, deleteMyAccount, downloadMyData } from '@/lib/api';
import { noteAccountDeleted } from '@/lib/auth';
import { saveFile } from '@/lib/save-file';

/** "Download your data": everything NEXUS holds about the user, as a JSON file. */
export function DownloadData({ announce }: { announce: (notice: string) => void }) {
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    announce('Gathering your data…');
    try {
      const { blob, filename } = await downloadMyData();
      saveFile(blob, filename);
      announce(`Your data is downloading as ${filename}.`);
    } catch (error) {
      announce(
        error instanceof ApiError && error.body?.code === 'rate_limited'
          ? 'You’ve downloaded your data a few times just now. Wait a minute, then try again.'
          : 'Your data couldn’t be downloaded. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Download your data</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Everything NEXUS holds about you, as one JSON file: your profile and settings, chats,
          memories, the details of your documents and pictures, tasks, and usage. Your files
          themselves stay on the Knowledge page.
        </p>
      </div>
      <Button variant="outline" disabled={busy} onClick={() => void download()}>
        <DownloadIcon aria-hidden="true" />
        {busy ? 'Gathering…' : 'Download'}
      </Button>
    </div>
  );
}

type Failure = 'sign_in_again' | 'rate_limited' | 'failed' | null;

const FAILURE_TEXT: Record<Exclude<Failure, null>, string> = {
  sign_in_again: `For your safety, deleting your account needs a sign-in from the last ${String(
    RECENT_SIGN_IN_MINUTES,
  )} minutes. Sign in again, then come back here.`,
  rate_limited: 'Wait a minute, then try again.',
  failed: 'Your account couldn’t be deleted. Nothing was lost; try again.',
};

/**
 * "Delete your account": everything in it, for good, after the user types DELETE. The server
 * also asks for a recent sign-in; when it does, this offers to sign in again.
 */
export function DeleteAccount() {
  const { signOut } = useAuth();
  const confirmId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<Failure>(null);

  const confirmed = typed.trim() === DELETE_ACCOUNT_CONFIRMATION;

  const remove = async () => {
    if (!confirmed || deleting) return;
    setDeleting(true);
    setFailure(null);
    try {
      await deleteMyAccount();
    } catch (error) {
      const code = error instanceof ApiError ? error.body?.code : undefined;
      setFailure(
        code === 'recent_sign_in_required'
          ? 'sign_in_again'
          : code === 'rate_limited'
            ? 'rate_limited'
            : 'failed',
      );
      setDeleting(false);
      return;
    }
    // The sign-in page says the account is gone; signing out takes this browser there.
    noteAccountDeleted();
    await signOut();
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Delete your account</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Deletes your account and everything in it, at once and for good. Download your data first
          if you want a copy.
        </p>
      </div>
      <Button
        variant="destructive"
        onClick={() => {
          setTyped('');
          setFailure(null);
          setOpen(true);
        }}
      >
        <Trash2Icon aria-hidden="true" />
        Delete account
      </Button>

      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!deleting) setOpen(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Delete your account?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                Your chats, memories, documents, pictures, tasks, settings and sign-in will be
                deleted at once. This can’t be undone, and nobody can bring them back.
              </p>
              <p>Signing in again later with the same account starts a new, empty NEXUS account.</p>
            </div>
          </AlertDialogDescription>
          <form
            className="space-y-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            <label htmlFor={confirmId} className="text-sm font-medium">
              Type {DELETE_ACCOUNT_CONFIRMATION} to confirm
            </label>
            <Input
              id={confirmId}
              value={typed}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={deleting}
              aria-describedby={failure ? `${confirmId}-failure` : undefined}
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
            {failure ? (
              <p
                id={`${confirmId}-failure`}
                role="alert"
                className="text-[13px] text-destructive-text"
              >
                {FAILURE_TEXT[failure]}
              </p>
            ) : null}
          </form>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            {failure === 'sign_in_again' ? (
              <Button size="lg" onClick={() => void signOut()}>
                Sign in again
              </Button>
            ) : (
              <Button
                size="lg"
                variant="danger"
                disabled={!confirmed || deleting}
                onClick={() => void remove()}
              >
                {deleting ? 'Deleting…' : 'Delete my account'}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
