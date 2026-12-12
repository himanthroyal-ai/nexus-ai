'use client';

import {
  ONBOARDING_TURNSTILE_ACTION,
  TERMS_VERSION,
  TimezoneSchema,
  type MeResponse,
} from '@nexus/shared';
import { CircleCheckIcon, LoaderCircleIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError, completeOnboarding } from '@/lib/api';
import { safeReturnPath } from '@/lib/auth';
import { TURNSTILE_SITE_KEY } from '@/lib/config';
import { AuthHeading } from './auth-frame';
import { useAuth } from './auth-provider';
import { Turnstile, type TurnstileHandle, type TurnstileProblem } from './turnstile';

/** The browser's time zone, if it is one the API accepts. */
function detectTimezone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return TimezoneSchema.safeParse(zone).success ? zone : null;
  } catch {
    return null;
  }
}

function failureMessage(failure: unknown): string {
  if (failure instanceof ApiError) {
    if (failure.status === 401) return 'Your session has ended. Sign in again.';
    if (failure.status === 400)
      return 'Something in the form wasn’t accepted. Check it and try again.';
    if (failure.body) return failure.message;
    if (failure.retryable) return 'We couldn’t save this right now. Please try again in a moment.';
  }
  return 'We couldn’t reach NEXUS AI. Check your connection and try again.';
}

const PROBLEMS: Record<TurnstileProblem, string> = {
  load: 'The security check couldn’t load. Check your connection, and allow challenges.cloudflare.com if something blocks it.',
  challenge: 'The security check ran into a problem. It will try again by itself.',
  unsupported: 'This browser isn’t supported by the security check. Please try another browser.',
};

const newTabLink =
  'font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none rounded-sm';

function NewTabLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer" className={newTabLink}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </Link>
  );
}

function Choice({
  name,
  checked,
  onSelect,
  title,
  description,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  description: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 transition-colors has-checked:border-ring has-checked:bg-surface-2 has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onSelect}
        className="mt-0.5 size-4 shrink-0 accent-accent-text focus-visible:outline-none"
      />
      <span className="space-y-0.5">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-[13px] text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

function OnboardingForm({
  me,
  email,
  onDone,
  onSignOut,
}: {
  me: MeResponse;
  email: string | null;
  onDone: (me: MeResponse) => void;
  onSignOut: () => void;
}) {
  const nameId = useId();
  const nameHintId = useId();
  const [displayName, setDisplayName] = useState(me.profile.displayName ?? '');
  const [timezone] = useState(detectTimezone);
  const [allowTraining, setAllowTraining] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [adult, setAdult] = useState(false);
  const [acceptsTerms, setAcceptsTerms] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [problem, setProblem] = useState<TurnstileProblem | null>(null);
  const [widgetKey, setWidgetKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setFailure('Please wait until the security check has finished.');
      return;
    }
    setSubmitting(true);
    setFailure(null);
    const name = displayName.trim();
    try {
      const updated = await completeOnboarding({
        turnstileToken: token,
        confirmAdult: true,
        termsVersion: TERMS_VERSION,
        allowTrainingProviders: allowTraining,
        memoryEnabled: rememberMe,
        ...(name ? { displayName: name } : {}),
        ...(timezone ? { timezone } : {}),
      });
      onDone(updated);
    } catch (error) {
      // A token works once, whatever happened to the request.
      setToken(null);
      turnstile.current?.reset();
      setFailure(failureMessage(error));
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      className="space-y-6 rounded-2xl border border-border bg-card p-5 shadow-xs sm:p-6"
    >
      <div className="space-y-2">
        <label htmlFor={nameId} className="block text-sm font-medium">
          Display name <span className="font-normal text-subtle-foreground">(optional)</span>
        </label>
        <Input
          id={nameId}
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value);
          }}
          maxLength={80}
          autoComplete="nickname"
          aria-describedby={nameHintId}
        />
        <p id={nameHintId} className="text-[13px] text-muted-foreground">
          {timezone
            ? `Shown in the app. Your time zone is set to ${timezone} from this browser.`
            : 'Shown in the app. You can change it later.'}
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-medium">
          Which free AI providers may answer you?
        </legend>
        <Choice
          name="training"
          checked={!allowTraining}
          onSelect={() => {
            setAllowTraining(false);
          }}
          title="Only providers that don’t train on my chats"
          description="Recommended. Fewer models, but your chats are never used to train them."
        />
        <Choice
          name="training"
          checked={allowTraining}
          onSelect={() => {
            setAllowTraining(true);
          }}
          title="Also providers that may train on my chats"
          description="More models. They never receive your memories or files, and aren’t used in the EEA, the UK or Switzerland. You can change this later."
        />
      </fieldset>

      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={rememberMe}
          onChange={(event) => {
            setRememberMe(event.target.checked);
          }}
          className="mt-0.5 size-4 shrink-0 accent-accent-text"
        />
        <span>
          <span className="font-medium">Remember useful things about me</span>
          <span className="mt-0.5 block text-[13px] text-muted-foreground">
            Like your preferences or your work, to tailor answers. You can see, edit and delete
            every memory, or switch this off, on the Memory page.
          </span>
        </span>
      </label>

      <div className="space-y-3">
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            required
            checked={adult}
            onChange={(event) => {
              setAdult(event.target.checked);
            }}
            className="mt-0.5 size-4 shrink-0 accent-accent-text"
          />
          <span>I am 18 or older.</span>
        </label>
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            required
            checked={acceptsTerms}
            onChange={(event) => {
              setAcceptsTerms(event.target.checked);
            }}
            className="mt-0.5 size-4 shrink-0 accent-accent-text"
          />
          <span>
            I agree to the <NewTabLink href="/terms">Terms of Use</NewTabLink> and have read the{' '}
            <NewTabLink href="/privacy">Privacy Notice</NewTabLink>.
          </span>
        </label>
      </div>

      <div className="space-y-2">
        {TURNSTILE_SITE_KEY ? (
          <Turnstile
            key={widgetKey}
            ref={turnstile}
            siteKey={TURNSTILE_SITE_KEY}
            action={ONBOARDING_TURNSTILE_ACTION}
            onToken={(next) => {
              setToken(next);
              if (next) setProblem(null);
            }}
            onProblem={setProblem}
          />
        ) : null}
        <div aria-live="polite" className="text-center text-[13px]">
          {!TURNSTILE_SITE_KEY ? (
            <p className="text-destructive">
              The security check isn’t set up for this copy of NEXUS AI.
            </p>
          ) : problem ? (
            <p className="text-destructive">
              {PROBLEMS[problem]}{' '}
              {problem === 'load' ? (
                <button
                  type="button"
                  className="font-medium underline underline-offset-4"
                  onClick={() => {
                    setProblem(null);
                    setWidgetKey((key) => key + 1);
                  }}
                >
                  Load it again
                </button>
              ) : null}
            </p>
          ) : token ? (
            <p className="flex items-center justify-center gap-1.5 text-muted-foreground">
              <CircleCheckIcon className="size-3.5 text-success" aria-hidden="true" />
              Security check passed
            </p>
          ) : null}
        </div>
      </div>

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      ) : null}

      <Button type="submit" size="lg" className="h-10 w-full" disabled={submitting}>
        {submitting ? <LoaderCircleIcon className="animate-spin" aria-hidden="true" /> : null}
        {submitting ? 'Setting up your account…' : 'Continue'}
      </Button>

      {email ? (
        <p className="text-center text-[13px] text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{email}</span>.{' '}
          <button
            type="button"
            onClick={onSignOut}
            className="rounded-sm font-medium underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            Not you?
          </button>
        </p>
      ) : null}
    </form>
  );
}

function Pending() {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
      Loading your account…
    </div>
  );
}

export function OnboardingPanel() {
  const next = safeReturnPath(useSearchParams().get('next'));
  const { state, setMe, reloadMe, signOut } = useAuth();
  const router = useRouter();

  const onboarded = state.status === 'signed_in' && state.me?.onboarded === true;
  useEffect(() => {
    if (state.status === 'signed_out') {
      router.replace(next === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(next)}`);
    } else if (onboarded) {
      router.replace(next);
    }
  }, [state.status, onboarded, next, router]);

  let body: ReactNode = <Pending />;
  if (state.status === 'unconfigured') {
    body = (
      <p className="text-center text-sm text-muted-foreground">
        Sign-in isn’t set up for this copy of NEXUS AI yet.
      </p>
    );
  } else if (state.status === 'signed_in' && state.meError) {
    body = (
      <div className="space-y-4 text-center">
        <p className="text-sm text-muted-foreground">
          We couldn’t load your account. Check your connection and try again.
        </p>
        <Button
          size="lg"
          onClick={() => {
            reloadMe();
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else if (state.status === 'signed_in' && state.me && !state.me.onboarded) {
    body = (
      <OnboardingForm
        me={state.me}
        email={state.user.email}
        onDone={(updated) => {
          setMe(updated);
          router.replace(next);
        }}
        onSignOut={() => {
          void signOut();
        }}
      />
    );
  }

  return (
    <div className="w-full max-w-md space-y-6">
      <AuthHeading title="Set up your account" description="A few quick choices, then you’re in." />
      {body}
    </div>
  );
}

export function OnboardingSkeleton() {
  return (
    <div className="w-full max-w-md space-y-6">
      <AuthHeading title="Set up your account" description="A few quick choices, then you’re in." />
      <Pending />
    </div>
  );
}
