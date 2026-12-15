'use client';

import type { MeResponse } from '@nexus/shared';
import { useId, useMemo, useState, type SubmitEvent } from 'react';
import { useAuth } from '@/components/auth/auth-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { ApiError, updateProfile } from '@/lib/api';
import { deviceTimeZone, timeZoneChoices } from '@/lib/settings';
import { SettingsSection } from './settings-section';

/** Profile (UI_DESIGN §7): the name NEXUS shows, the email, and the time zone for dates. */
export function ProfileSection({ me, email }: { me: MeResponse; email: string | null }) {
  const { updateMe } = useAuth();
  const nameId = useId();
  const zoneId = useId();
  const savedName = me.profile.displayName ?? '';
  const savedZone = me.profile.timezone ?? '';
  const [device] = useState(deviceTimeZone);
  const [name, setName] = useState(savedName);
  const [zone, setZone] = useState(me.profile.timezone ?? device ?? 'UTC');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const zones = useMemo(() => timeZoneChoices(zone), [zone]);

  const changed = name.trim() !== savedName || zone !== savedZone;

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setNotice('');
    try {
      const profile = await updateProfile({ displayName: name.trim(), timezone: zone });
      updateMe((current) => ({ ...current, profile }));
      setName(profile.displayName ?? '');
      setNotice('Saved.');
    } catch (error) {
      setNotice(
        error instanceof ApiError && error.status === 400
          ? 'Check your name and time zone, then save again.'
          : 'Your profile couldn’t be saved. Try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection id="profile" title="Profile" notice={notice}>
      <form className="space-y-4" onSubmit={(event) => void save(event)}>
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="text-sm font-medium">
            Name
          </label>
          <Input
            id={nameId}
            value={name}
            maxLength={80}
            autoComplete="name"
            aria-describedby={`${nameId}-hint`}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <p id={`${nameId}-hint`} className="text-[13px] text-muted-foreground">
            Shown in the app. Leave it blank to show your email instead.
          </p>
        </div>

        <div className="space-y-1.5">
          <p className="text-sm font-medium">Email</p>
          <p className="text-sm text-muted-foreground">{email ?? 'No email on this account'}</p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={zoneId} className="text-sm font-medium">
            Time zone
          </label>
          <NativeSelect
            id={zoneId}
            value={zone}
            aria-describedby={`${zoneId}-hint`}
            onChange={(event) => {
              setZone(event.target.value);
            }}
          >
            {zones.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </NativeSelect>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p id={`${zoneId}-hint`} className="text-[13px] text-muted-foreground">
              NEXUS uses it for today’s date and the time in answers.
            </p>
            {device !== null && device !== zone ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setZone(device);
                }}
              >
                Use this device’s ({device.replaceAll('_', ' ')})
              </Button>
            ) : null}
          </div>
        </div>

        <Button type="submit" disabled={!changed || saving}>
          {saving ? 'Saving…' : 'Save profile'}
        </Button>
      </form>
    </SettingsSection>
  );
}
