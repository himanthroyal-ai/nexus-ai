'use client';

import type { Preferences } from '@nexus/shared';
import Link from 'next/link';
import { useId, useMemo, useState, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { NativeSelect } from '@/components/ui/native-select';
import { SettingSwitch } from '@/components/ui/setting-switch';
import { languageChoices, STYLE_CHOICES } from '@/lib/settings';
import { SettingsSection } from './settings-section';
import { useSavePreferences } from './use-save-preferences';

/** The longest custom instructions the API takes (PreferencesSchema). */
export const INSTRUCTIONS_LIMIT = 4000;

const NOT_SAVED = 'Your choice couldn’t be saved. Try again.';

/**
 * Personalization (UI_DESIGN §7): instructions NEXUS follows in every chat, how long answers
 * are, which language they are in, and whether new chats start with Web on.
 */
export function PersonalizationSection({ preferences }: { preferences: Preferences }) {
  const save = useSavePreferences();
  const instructionsId = useId();
  const languageId = useId();
  const [draft, setDraft] = useState(preferences.customInstructions);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [notice, setNotice] = useState('');
  const languages = useMemo(
    () => languageChoices(preferences.preferredLanguage),
    [preferences.preferredLanguage],
  );

  const instructionsChanged = draft.trim() !== preferences.customInstructions;

  const saveInstructions = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!instructionsChanged || savingInstructions) return;
    setSavingInstructions(true);
    setNotice('');
    const customInstructions = draft.trim();
    const saved = await save({ customInstructions });
    setSavingInstructions(false);
    if (saved) setDraft(customInstructions);
    setNotice(saved ? 'Instructions saved.' : 'Your instructions couldn’t be saved. Try again.');
  };

  const choose = async (patch: Parameters<typeof save>[0], done: string) => {
    setNotice('');
    setNotice((await save(patch)) ? done : NOT_SAVED);
  };

  return (
    <SettingsSection
      id="personalization"
      title="Personalization"
      description={
        <>
          How NEXUS answers you. What it remembers about you is on the{' '}
          <Link href="/memory" className="text-accent-text underline underline-offset-4">
            Memory page
          </Link>
          .
        </>
      }
      notice={notice}
    >
      <div className="space-y-6">
        <form className="space-y-1.5" onSubmit={(event) => void saveInstructions(event)}>
          <label htmlFor={instructionsId} className="text-sm font-medium">
            Custom instructions
          </label>
          <p id={`${instructionsId}-hint`} className="text-[13px] text-muted-foreground">
            NEXUS follows these in every chat, unless they conflict with its safety rules. For
            example: “I’m a nurse in Pune. Use metric units and explain medical terms simply.”
          </p>
          <textarea
            id={instructionsId}
            value={draft}
            maxLength={INSTRUCTIONS_LIMIT}
            rows={5}
            aria-describedby={`${instructionsId}-hint ${instructionsId}-count`}
            className="block w-full resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50"
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
          <div className="flex items-center justify-between gap-3">
            <p id={`${instructionsId}-count`} className="text-xs text-subtle-foreground">
              {draft.length.toLocaleString('en')} of {INSTRUCTIONS_LIMIT.toLocaleString('en')}{' '}
              characters
            </p>
            <Button type="submit" size="sm" disabled={!instructionsChanged || savingInstructions}>
              {savingInstructions ? 'Saving…' : 'Save instructions'}
            </Button>
          </div>
        </form>

        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Answer length</legend>
          {STYLE_CHOICES.map((style) => (
            <Choice
              key={style.value}
              name="response-style"
              checked={preferences.responseStyle === style.value}
              onSelect={() => {
                void choose(
                  { responseStyle: style.value },
                  `Answers will be ${style.title.toLowerCase()}.`,
                );
              }}
              title={style.title}
              description={style.description}
            />
          ))}
        </fieldset>

        <div className="space-y-1.5">
          <label htmlFor={languageId} className="text-sm font-medium">
            Answer language
          </label>
          <NativeSelect
            id={languageId}
            value={preferences.preferredLanguage}
            aria-describedby={`${languageId}-hint`}
            onChange={(event) => {
              const preferredLanguage = event.target.value;
              void choose({ preferredLanguage }, 'Answer language saved.');
            }}
          >
            {languages.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </NativeSelect>
          <p id={`${languageId}-hint`} className="text-[13px] text-muted-foreground">
            “Match my message” answers in the language you write in. Choose a language to get
            answers in it even when you write in another; you can still ask for a different one in a
            message.
          </p>
        </div>

        <SettingSwitch
          label="Start new chats with Web on"
          description="NEXUS may search the web for answers in new chats. You can turn it off in any chat."
          checked={preferences.webSearchDefault}
          disabled={false}
          onChange={(webSearchDefault) => {
            void choose(
              { webSearchDefault },
              webSearchDefault
                ? 'New chats will start with Web on.'
                : 'New chats will start with Web off.',
            );
          }}
        />
      </div>
    </SettingsSection>
  );
}
