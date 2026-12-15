'use client';

import { LoaderCircleIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cleanCode, verifySignInCode, type CodeOutcome } from '@/lib/two-factor';
import { AuthHeading } from './auth-frame';
import { useAuth } from './auth-provider';

/** What to say when a code isn't accepted. */
export const CODE_PROBLEMS: Record<Exclude<CodeOutcome, 'ok'> | 'malformed', string> = {
  malformed: 'Enter the 6 digits your authenticator app shows.',
  wrong_code: 'That code didn’t work. Enter the one your app shows now.',
  too_many_tries: 'Too many tries. Wait a minute, then try again.',
  failed: 'The code couldn’t be checked. Check your connection and try again.',
};

/** A six-digit code from an authenticator app, with its label and any problem. */
export function CodeField({
  label,
  value,
  onChange,
  problem,
  disabled,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  problem: string | null;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        spellCheck={false}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-invalid={problem !== null}
        aria-describedby={problem ? `${id}-problem` : undefined}
        className="w-40 font-mono tracking-[0.3em]"
      />
      {problem ? (
        <p id={`${id}-problem`} role="alert" className="text-sm text-destructive-text">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The second step of signing in, for an account with an authenticator app. Once the code is
 * accepted the session is upgraded and the sign-in page carries on to where the user was going.
 */
export function SecondFactorPanel() {
  const { state, signOut } = useAuth();
  const [typed, setTyped] = useState('');
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const email = state.status === 'second_factor' ? state.user.email : null;

  const submit = async () => {
    if (checking) return;
    const code = cleanCode(typed);
    if (!code) {
      setProblem(CODE_PROBLEMS.malformed);
      return;
    }
    setChecking(true);
    setProblem(null);
    const outcome = await verifySignInCode(code);
    // On success the auth provider hears of the new session and the page moves on.
    if (outcome !== 'ok') {
      setProblem(CODE_PROBLEMS[outcome]);
      setTyped('');
      setChecking(false);
    }
  };

  return (
    <div className="w-full max-w-sm space-y-6">
      <AuthHeading
        title="Enter your code"
        description={
          email
            ? `Two-factor sign-in is on for ${email}. Open your authenticator app and enter the code it shows for NEXUS AI.`
            : 'Two-factor sign-in is on. Open your authenticator app and enter the code it shows for NEXUS AI.'
        }
      />
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-xs sm:p-6"
      >
        <CodeField
          label="6-digit code"
          value={typed}
          onChange={setTyped}
          problem={problem}
          disabled={checking}
          autoFocus
        />
        <Button type="submit" className="h-11 w-full" disabled={checking} aria-busy={checking}>
          {checking ? <LoaderCircleIcon className="animate-spin" aria-hidden="true" /> : null}
          {checking ? 'Checking…' : 'Continue'}
        </Button>
      </form>
      <div className="space-y-2 text-center text-sm text-muted-foreground">
        <p>
          Lost your authenticator app? Add NEXUS to a new one with the setup key you saved, or ask
          whoever runs this NEXUS to turn two-factor sign-in off for your account.
        </p>
        <Button variant="ghost" onClick={() => void signOut()}>
          Use another account
        </Button>
      </div>
    </div>
  );
}
