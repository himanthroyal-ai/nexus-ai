'use client';

import { SettingsIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import { fetchModels } from '@/lib/chat/api';
import { ModelsSection, type ModelsLoad } from './models-section';
import { PersonalizationSection } from './personalization-section';
import { PrivacySection } from './privacy-section';
import { ProfileSection } from './profile-section';
import { SecuritySection } from './security-section';

const SECTIONS = [
  { id: 'profile', title: 'Profile' },
  { id: 'personalization', title: 'Personalization' },
  { id: 'models', title: 'Models' },
  { id: 'privacy', title: 'Privacy & data' },
  { id: 'security', title: 'Security' },
] as const;

/** Settings (UI_DESIGN §7): the user's profile and how NEXUS works for them. */
export function SettingsScreen() {
  const { state } = useAuth();
  const me = state.status === 'signed_in' ? state.me : null;
  const email = state.status === 'signed_in' ? (state.user.email ?? null) : null;
  const [models, setModels] = useState<ModelsLoad>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchModels({ signal: controller.signal }).then(
      (list) => {
        setModels({ status: 'ready', models: list.models });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setModels({ status: 'failed', error });
      },
    );
    return () => {
      controller.abort();
    };
  }, [attempt]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <SettingsIcon aria-hidden="true" className="size-5 text-accent-text" />
        Settings
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Your profile, and how NEXUS answers you. Changes are saved as you make them, except text,
        which has its own Save button.
      </p>

      <nav aria-label="Settings sections" className="mt-4">
        <ul className="flex flex-wrap gap-2">
          {SECTIONS.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="inline-flex h-8 items-center rounded-full border px-3 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50"
              >
                {section.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {me ? (
        <div className="mt-8 space-y-8">
          <ProfileSection me={me} email={email} />
          <PersonalizationSection preferences={me.preferences} />
          <ModelsSection
            preferences={me.preferences}
            models={models}
            onRetry={() => {
              setModels({ status: 'loading' });
              setAttempt((current) => current + 1);
            }}
          />
          <PrivacySection preferences={me.preferences} models={models} />
          <SecuritySection />
        </div>
      ) : (
        <div className="mt-8 space-y-3" aria-busy="true">
          <p className="sr-only">Loading your settings…</p>
          <div className="h-40 animate-pulse rounded-xl bg-surface-2" />
          <div className="h-64 animate-pulse rounded-xl bg-surface-2" />
        </div>
      )}
    </div>
  );
}
