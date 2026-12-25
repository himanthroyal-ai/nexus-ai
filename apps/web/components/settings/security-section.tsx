'use client';

/* eslint-disable @next/next/no-img-element -- the QR code is a data: URL; there is nothing
   for next/image to optimise, and this static site has no image server. */

import type { DeviceSession } from '@nexus/shared';
import { LaptopIcon, LogOutIcon, ShieldCheckIcon, SmartphoneIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CODE_PROBLEMS, CodeField } from '@/components/auth/second-factor-panel';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { fetchDevices } from '@/lib/api';
import { describeDevice, lastActive } from '@/lib/devices';
import {
  cancelAuthenticatorSetup,
  cleanCode,
  removeAuthenticator,
  signOutOtherDevices,
  startAuthenticatorSetup,
  verifiedAuthenticator,
  verifyCode,
  type AuthenticatorSetup,
} from '@/lib/two-factor';
import { SettingsSection } from './settings-section';

type Announce = (notice: string) => void;

type TwoFactorState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'off' }
  | { status: 'starting' }
  | { status: 'setting_up'; setup: AuthenticatorSetup }
  | { status: 'on'; factorId: string };

/** Setting up an authenticator app: scan or type the key, then prove it with a code. */
function AuthenticatorSetupForm({
  setup,
  onDone,
  onCancel,
}: {
  setup: AuthenticatorSetup;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async () => {
    if (checking) return;
    const code = cleanCode(typed);
    if (!code) {
      setProblem(CODE_PROBLEMS.malformed);
      return;
    }
    setChecking(true);
    setProblem(null);
    const outcome = await verifyCode(setup.factorId, code);
    if (outcome === 'ok') {
      onDone();
      return;
    }
    setProblem(CODE_PROBLEMS[outcome]);
    setTyped('');
    setChecking(false);
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="mt-4 space-y-4"
    >
      <ol className="list-decimal space-y-4 pl-5 text-sm">
        <li className="space-y-2">
          <p>
            Scan this QR code with an authenticator app, such as Google Authenticator, Microsoft
            Authenticator or your password manager.
          </p>
          <img
            src={setup.qrCode}
            alt="QR code to scan with your authenticator app"
            width={176}
            height={176}
            className="rounded-lg border bg-white p-2"
          />
          <p className="text-muted-foreground">
            Can’t scan it? Enter this setup key instead. Keep a copy somewhere safe, like your
            password manager: with it you can add NEXUS to a new phone.
          </p>
          <p>
            <code
              aria-label="Setup key"
              className="rounded-md bg-surface-2 px-2 py-1 font-mono text-[13px] break-all select-all"
            >
              {setup.secret}
            </code>
          </p>
        </li>
        <li>
          <CodeField
            label="Enter the 6-digit code the app shows"
            value={typed}
            onChange={setTyped}
            problem={problem}
            disabled={checking}
          />
        </li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={checking} aria-busy={checking}>
          {checking ? 'Checking…' : 'Turn on'}
        </Button>
        <Button type="button" variant="outline" disabled={checking} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Two-factor sign-in with an authenticator app: on, off, or being set up. */
export function TwoFactorSetting({ announce }: { announce: Announce }) {
  const [state, setState] = useState<TwoFactorState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [confirmOff, setConfirmOff] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [offFailed, setOffFailed] = useState(false);

  useEffect(() => {
    let current = true;
    verifiedAuthenticator().then(
      (factor) => {
        if (current) setState(factor ? { status: 'on', factorId: factor.id } : { status: 'off' });
      },
      () => {
        if (current) setState({ status: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  const start = async () => {
    setState({ status: 'starting' });
    announce('');
    try {
      setState({ status: 'setting_up', setup: await startAuthenticatorSetup() });
    } catch {
      setState({ status: 'off' });
      announce('Two-factor sign-in couldn’t be set up right now. Try again.');
    }
  };

  const turnOff = async (factorId: string) => {
    setTurningOff(true);
    setOffFailed(false);
    try {
      await removeAuthenticator(factorId);
    } catch {
      setOffFailed(true);
      setTurningOff(false);
      return;
    }
    setTurningOff(false);
    setConfirmOff(false);
    setState({ status: 'off' });
    announce('Two-factor sign-in is off.');
  };

  let body;
  if (state.status === 'loading') {
    body = <p className="text-[13px] text-muted-foreground">Checking…</p>;
  } else if (state.status === 'failed') {
    body = (
      <Button
        variant="outline"
        onClick={() => {
          setState({ status: 'loading' });
          setAttempt((count) => count + 1);
        }}
      >
        Try again
      </Button>
    );
  } else if (state.status === 'setting_up') {
    const { setup } = state;
    body = (
      <AuthenticatorSetupForm
        setup={setup}
        onDone={() => {
          setState({ status: 'on', factorId: setup.factorId });
          announce(
            'Two-factor sign-in is on. Each sign-in, here and on your other devices, now asks for a code.',
          );
        }}
        onCancel={() => {
          void cancelAuthenticatorSetup(setup.factorId);
          setState({ status: 'off' });
        }}
      />
    );
  } else if (state.status === 'on') {
    body = (
      <Button
        variant="outline"
        onClick={() => {
          setOffFailed(false);
          setConfirmOff(true);
        }}
      >
        Turn off
      </Button>
    );
  } else {
    body = (
      <Button disabled={state.status === 'starting'} onClick={() => void start()}>
        <ShieldCheckIcon aria-hidden="true" />
        {state.status === 'starting' ? 'Setting up…' : 'Turn on'}
      </Button>
    );
  }

  const setUp = state.status === 'setting_up';
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            Two-factor sign-in{' '}
            {state.status === 'on' ? (
              <span className="bg-accent-subtle ml-1 rounded-full px-2 py-0.5 text-xs font-medium text-accent-text">
                On
              </span>
            ) : null}
          </p>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {state.status === 'on'
              ? 'Each sign-in asks for a code from your authenticator app as well, so your GitHub or Google account alone isn’t enough to get in.'
              : 'Ask for a code from an authenticator app each time you sign in, as well as your GitHub or Google account.'}
          </p>
          {state.status === 'failed' ? (
            <p role="alert" className="mt-1 text-[13px] text-destructive-text">
              We couldn’t check whether it’s on.
            </p>
          ) : null}
        </div>
        {setUp ? null : body}
      </div>
      {setUp ? body : null}

      <AlertDialog
        open={confirmOff}
        onOpenChange={(next) => {
          if (!turningOff) setConfirmOff(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Turn off two-factor sign-in?</AlertDialogTitle>
          <AlertDialogDescription>
            Signing in will need only your GitHub or Google account again. You can turn it back on
            at any time, with your authenticator app set up afresh.
          </AlertDialogDescription>
          {offFailed ? (
            <p role="alert" className="text-[13px] text-destructive-text">
              It couldn’t be turned off. Try again.
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={turningOff}>Keep it on</AlertDialogCancel>
            <Button
              size="lg"
              variant="danger"
              disabled={turningOff}
              onClick={() => {
                if (state.status === 'on') void turnOff(state.factorId);
              }}
            >
              {turningOff ? 'Turning off…' : 'Turn off'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

type DevicesState =
  { status: 'loading' } | { status: 'failed' } | { status: 'ready'; devices: DeviceSession[] };

function DeviceIcon({ userAgent }: { userAgent: string | null }) {
  const phone = userAgent !== null && /\b(iPhone|Android|Mobile)\b/.test(userAgent);
  const Icon = phone ? SmartphoneIcon : LaptopIcon;
  return <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

/** The devices signed in to the account, and signing out all but this one. */
export function DevicesSetting({ announce }: { announce: Announce }) {
  const [state, setState] = useState<DevicesState>({ status: 'loading' });
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchDevices({ signal: controller.signal }).then(
      (devices) => {
        setState({ status: 'ready', devices });
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'failed' });
      },
    );
    return () => {
      controller.abort();
    };
  }, []);

  const reload = async () => {
    try {
      setState({ status: 'ready', devices: await fetchDevices() });
    } catch {
      setState({ status: 'failed' });
    }
  };

  const others = state.status === 'ready' ? state.devices.filter((d) => !d.current).length : 0;

  const signOutOthers = async () => {
    setSigningOut(true);
    announce('');
    try {
      await signOutOtherDevices();
    } catch {
      announce('Your other devices couldn’t be signed out. Try again.');
      setSigningOut(false);
      return;
    }
    await reload();
    setSigningOut(false);
    announce(
      others === 1
        ? 'Signed out of 1 other device.'
        : `Signed out of ${String(others)} other devices.`,
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Signed-in devices</p>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            Don’t recognise one? Sign out of every other device, and they’ll need to sign in again.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={others === 0 || signingOut}
          onClick={() => void signOutOthers()}
        >
          <LogOutIcon aria-hidden="true" />
          {signingOut ? 'Signing out…' : 'Sign out of other devices'}
        </Button>
      </div>
      {state.status === 'loading' ? (
        <p className="text-[13px] text-muted-foreground">Loading your devices…</p>
      ) : state.status === 'failed' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-[13px] text-destructive-text">
            Your devices couldn’t be loaded.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setState({ status: 'loading' });
              void reload();
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <ul aria-label="Signed-in devices" className="divide-y rounded-lg border">
          {state.devices.map((device) => (
            <li key={device.id} className="flex items-start gap-3 px-3 py-2.5">
              <DeviceIcon userAgent={device.userAgent} />
              <div className="min-w-0">
                <p className="text-sm">
                  {describeDevice(device.userAgent)}
                  {/* A real space, so it reads "Chrome on Linux This device", not run together. */}
                  {device.current ? (
                    <>
                      {' '}
                      <span className="ml-1 text-xs font-medium text-accent-text">This device</span>
                    </>
                  ) : null}
                </p>
                <p className="text-[13px] text-muted-foreground">
                  {device.current ? 'Active now' : lastActive(device.lastActiveAt)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Settings → Security: two-factor sign-in, and the devices signed in. */
export function SecuritySection() {
  const [notice, setNotice] = useState('');
  return (
    <SettingsSection id="security" title="Security" notice={notice}>
      <div className="space-y-3">
        <TwoFactorSetting announce={setNotice} />
        <hr className="border-border" />
        <DevicesSetting announce={setNotice} />
      </div>
    </SettingsSection>
  );
}
