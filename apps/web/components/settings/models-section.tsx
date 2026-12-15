'use client';

import type { ModelOption, Preferences } from '@nexus/shared';
import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { defaultModelChoices } from '@/lib/settings';
import { SettingsSection } from './settings-section';
import { useSavePreferences } from './use-save-preferences';

export type ModelsLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly models: readonly ModelOption[] };

/** Models (UI_DESIGN §7): the model new chats start with. Each chat can still pick another. */
export function ModelsSection({
  preferences,
  models,
  onRetry,
}: {
  preferences: Preferences;
  models: ModelsLoad;
  onRetry: () => void;
}) {
  const save = useSavePreferences();
  const selectId = useId();
  const [notice, setNotice] = useState('');
  const list = models.status === 'ready' ? models.models : null;
  const choices = useMemo(
    () => defaultModelChoices(list, preferences.defaultModel),
    [list, preferences.defaultModel],
  );

  return (
    <SettingsSection
      id="models"
      title="Models"
      description="Every model NEXUS offers is free. Auto picks one that is answering and has free quota left, and switches if it fails."
      notice={notice}
    >
      <div className="space-y-1.5">
        <label htmlFor={selectId} className="text-sm font-medium">
          Default model for new chats
        </label>
        <NativeSelect
          id={selectId}
          value={preferences.defaultModel}
          disabled={models.status !== 'ready'}
          aria-describedby={`${selectId}-hint`}
          onChange={(event) => {
            const defaultModel = event.target.value;
            setNotice('');
            void save({ defaultModel }).then((saved) => {
              setNotice(
                saved ? 'Default model saved.' : 'Your choice couldn’t be saved. Try again.',
              );
            });
          }}
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value} disabled={choice.disabled}>
              {choice.label}
            </option>
          ))}
        </NativeSelect>
        <p id={`${selectId}-hint`} className="text-[13px] text-muted-foreground">
          {models.status === 'loading'
            ? 'Loading the models…'
            : 'You can change the model in any chat, from the model menu above the message box.'}
        </p>
        {models.status === 'failed' ? (
          <div className="flex flex-wrap items-center gap-3 pt-1 text-sm">
            <p>The list of models couldn’t be loaded.</p>
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}
