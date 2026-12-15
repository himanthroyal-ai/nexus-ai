'use client';

import type { Preferences } from '@nexus/shared';
import { useState } from 'react';
import { SettingSwitch } from '@/components/ui/setting-switch';
import { trainingOptInNote, trainingOptInPatch } from '@/lib/settings';
import { DeleteAccount, DownloadData } from './account-data';
import type { ModelsLoad } from './models-section';
import { SettingsSection } from './settings-section';
import { useSavePreferences } from './use-save-preferences';

/**
 * Privacy & data (UI_DESIGN §7, ADR-016): whether free providers that may train on chats
 * (Gemini's free tier) may answer, off unless the user opts in, here or at onboarding; then
 * downloading everything, and deleting the account.
 */
export function PrivacySection({
  preferences,
  models,
}: {
  preferences: Preferences;
  models: ModelsLoad;
}) {
  const save = useSavePreferences();
  const [notice, setNotice] = useState('');
  const note = models.status === 'ready' ? trainingOptInNote(models.models) : null;

  return (
    <SettingsSection id="privacy" title="Privacy & data" notice={notice}>
      <div className="space-y-3">
        <SettingSwitch
          label="Let providers that may train on my chats answer"
          description="Some free providers, like Google’s Gemini, may use what they receive to improve their models, and people may review it. Turning this on adds their models to Auto and the model menu. They never receive your memories or files, and aren’t used in the EEA, the UK or Switzerland."
          checked={preferences.allowTrainingProviders}
          disabled={false}
          onChange={(allow) => {
            const list = models.status === 'ready' ? models.models : [];
            const patch = trainingOptInPatch(allow, preferences.defaultModel, list);
            setNotice('');
            void save(patch).then((saved) => {
              if (!saved) {
                setNotice('Your choice couldn’t be saved. Try again.');
              } else if (allow) {
                setNotice('Providers that may train on your chats can now answer.');
              } else {
                setNotice(
                  patch.defaultModel === undefined
                    ? 'Only providers that don’t train on your chats will answer.'
                    : 'Only providers that don’t train on your chats will answer. Your default model is Auto again.',
                );
              }
            });
          }}
        />
        {note === 'region' ? (
          <p className="text-[13px] text-muted-foreground">
            These models aren’t offered in your region, so this setting changes nothing there.
          </p>
        ) : note === 'none' ? (
          <p className="text-[13px] text-muted-foreground">
            No model of this kind is set up right now, so this setting changes nothing yet.
          </p>
        ) : null}
        <hr className="border-border" />
        <DownloadData announce={setNotice} />
        <hr className="border-border" />
        <DeleteAccount />
      </div>
    </SettingsSection>
  );
}
