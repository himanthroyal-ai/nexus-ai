// @vitest-environment happy-dom
import type { MeResponse, ModelOption, Preferences, PreferencesPatch } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsScreen } from '@/components/settings/settings-screen';
import type * as ApiModule from '@/lib/api';
import { ApiError } from '@/lib/api';
import type * as ChatApiModule from '@/lib/chat/api';
import type * as TwoFactorModule from '@/lib/two-factor';

const api = vi.hoisted(() => ({
  updatePreferences: vi.fn(),
  updateProfile: vi.fn(),
  // The Security section's (test/security-section.test.tsx covers it).
  fetchDevices: vi.fn(() => Promise.resolve([])),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));
vi.mock('@/lib/two-factor', async (importOriginal) => ({
  ...(await importOriginal<typeof TwoFactorModule>()),
  verifiedAuthenticator: () => Promise.resolve(null),
}));
const chatApi = vi.hoisted(() => ({ fetchModels: vi.fn() }));
vi.mock('@/lib/chat/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatApiModule>()),
  ...chatApi,
}));

/** The signed-in account, kept the way AuthProvider keeps it: updates re-render the page. */
const account = vi.hoisted(() => {
  let me: MeResponse | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => me,
    set: (next: MeResponse) => {
      me = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});
vi.mock('@/components/auth/auth-provider', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useAuth: () => {
      const me = useSyncExternalStore(account.subscribe, account.get);
      return {
        state: {
          status: 'signed_in',
          user: { id: 'u1', email: 'ada@example.com' },
          me,
          meError: null,
        },
        setMe: account.set,
        updateMe: (change: (me: MeResponse) => MeResponse) => {
          const current = account.get();
          if (current) account.set(change(current));
        },
      };
    },
  };
});

const PREFERENCES: Preferences = {
  customInstructions: '',
  responseStyle: 'balanced',
  preferredLanguage: 'und',
  defaultModel: 'auto',
  memoryEnabled: true,
  memoryAutoExtract: true,
  webSearchDefault: false,
  allowTrainingProviders: false,
  theme: 'system',
};
const ME: MeResponse = {
  profile: {
    id: '00000000-0000-4000-8000-000000000001',
    displayName: 'Ada',
    avatarUrl: null,
    timezone: 'Asia/Kolkata',
  },
  preferences: PREFERENCES,
  onboarded: true,
  isAdmin: false,
};

const model = (id: string, extra: Partial<ModelOption> = {}): ModelOption => ({
  id,
  name: id.split(':')[1] ?? id,
  provider: id.split(':')[0] ?? id,
  providerName: 'Groq',
  contextWindow: 131_072,
  vision: false,
  mayTrain: false,
  status: 'ready',
  availableAt: null,
  answersLeft: null,
  blocked: null,
  ...extra,
});
const GROQ = model('groq:openai/gpt-oss-120b');
const GEMINI = model('gemini:gemini-2.5-flash', {
  providerName: 'Google',
  mayTrain: true,
  blocked: 'no_consent',
});

/** The server's answer to a preference change: the saved preferences after it. */
const savedAs = (patch: PreferencesPatch) =>
  Promise.resolve({ ...(account.get()?.preferences ?? PREFERENCES), ...patch });

beforeEach(() => {
  account.set(ME);
  chatApi.fetchModels.mockResolvedValue({ models: [GROQ, GEMINI] });
  api.updatePreferences.mockImplementation(savedAs);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const section = (name: string) => screen.getByRole('region', { name });
const status = (name: string) => within(section(name)).getByRole('status');

describe('SettingsScreen: profile', () => {
  it('shows the saved profile, and saves a changed name and time zone', async () => {
    api.updateProfile.mockResolvedValue({ ...ME.profile, displayName: 'Ada L.', timezone: 'UTC' });
    render(<SettingsScreen />);
    const profile = section('Profile');
    const name = within(profile).getByRole('textbox', { name: 'Name' });
    const zone = within(profile).getByRole('combobox', { name: 'Time zone' });
    const save = within(profile).getByRole('button', { name: 'Save profile' });

    expect((name as HTMLInputElement).value).toBe('Ada');
    expect((zone as HTMLSelectElement).value).toBe('Asia/Kolkata');
    expect(within(profile).getByText('ada@example.com')).toBeTruthy();
    expect((save as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(name, { target: { value: '  Ada L.  ' } });
    fireEvent.change(zone, { target: { value: 'UTC' } });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => {
      expect(status('Profile').textContent).toBe('Saved.');
    });
    expect(api.updateProfile).toHaveBeenCalledWith({ displayName: 'Ada L.', timezone: 'UTC' });
    expect(account.get()?.profile).toMatchObject({ displayName: 'Ada L.', timezone: 'UTC' });
    expect((name as HTMLInputElement).value).toBe('Ada L.');
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps what was typed and says so when the profile is not saved', async () => {
    const failure = (status: number, code: 'bad_request' | 'provider_unavailable') =>
      new ApiError(status, { code, message: 'No', traceId: 't'.repeat(32), retryable: false });
    api.updateProfile
      .mockRejectedValueOnce(failure(503, 'provider_unavailable'))
      .mockRejectedValueOnce(failure(400, 'bad_request'));
    render(<SettingsScreen />);
    const name = within(section('Profile')).getByRole('textbox', { name: 'Name' });
    const save = within(section('Profile')).getByRole('button', { name: 'Save profile' });
    fireEvent.change(name, { target: { value: 'Grace' } });
    fireEvent.click(save);

    await waitFor(() => {
      expect(status('Profile').textContent).toBe('Your profile couldn’t be saved. Try again.');
    });
    expect((name as HTMLInputElement).value).toBe('Grace');
    expect(account.get()?.profile.displayName).toBe('Ada');

    fireEvent.click(save);
    await waitFor(() => {
      expect(status('Profile').textContent).toBe('Check your name and time zone, then save again.');
    });
  });

  it('offers this device’s time zone when the saved one differs', () => {
    account.set({ ...ME, profile: { ...ME.profile, timezone: 'Pacific/Chatham' } });
    render(<SettingsScreen />);
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (device === 'Pacific/Chatham') {
      expect(screen.queryByRole('button', { name: /^Use this device’s/u })).toBeNull();
      return;
    }
    fireEvent.click(screen.getByRole('button', { name: /^Use this device’s/u }));
    const zone = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time zone' });
    expect(zone.value).not.toBe('Pacific/Chatham');
    expect(screen.queryByRole('button', { name: /^Use this device’s/u })).toBeNull();
  });
});

describe('SettingsScreen: personalization', () => {
  it('saves custom instructions, trimmed, and counts their characters', async () => {
    render(<SettingsScreen />);
    const box = screen.getByRole('textbox', { name: 'Custom instructions' });
    expect(screen.getByText('0 of 4,000 characters')).toBeTruthy();
    fireEvent.change(box, { target: { value: '  Use metric units.  ' } });
    expect(screen.getByText('21 of 4,000 characters')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }));

    await waitFor(() => {
      expect(status('Personalization').textContent).toBe('Instructions saved.');
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({
      customInstructions: 'Use metric units.',
    });
    expect((box as HTMLTextAreaElement).value).toBe('Use metric units.');
    expect(account.get()?.preferences.customInstructions).toBe('Use metric units.');
  });

  it('shows what the server saved, when it differs from what was sent', async () => {
    api.updatePreferences.mockResolvedValueOnce({
      ...PREFERENCES,
      customInstructions: 'Use metric units (as saved).',
    });
    render(<SettingsScreen />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Custom instructions' }), {
      target: { value: 'Use metric units.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }));
    await waitFor(() => {
      expect(account.get()?.preferences.customInstructions).toBe('Use metric units (as saved).');
    });
  });

  it('chooses the answer length at once, and goes back if it is not saved', async () => {
    render(<SettingsScreen />);
    fireEvent.click(screen.getByRole('radio', { name: /^Concise/u }));
    await waitFor(() => {
      expect(status('Personalization').textContent).toBe('Answers will be concise.');
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({ responseStyle: 'concise' });
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Concise/u }).checked).toBe(true);

    api.updatePreferences.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('radio', { name: /^Detailed/u }));
    await waitFor(() => {
      expect(status('Personalization').textContent).toBe(
        'Your choice couldn’t be saved. Try again.',
      );
    });
    expect(account.get()?.preferences.responseStyle).toBe('concise');
  });

  it('chooses an answer language, or "Match my message"', async () => {
    render(<SettingsScreen />);
    const language = screen.getByRole('combobox', { name: 'Answer language' });
    expect((language as HTMLSelectElement).value).toBe('und');
    expect(within(language).getByRole('option', { name: 'Match my message' })).toBeTruthy();
    fireEvent.change(language, { target: { value: 'hi' } });
    await waitFor(() => {
      expect(status('Personalization').textContent).toBe('Answer language saved.');
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({ preferredLanguage: 'hi' });
    expect((language as HTMLSelectElement).value).toBe('hi');
  });

  it('starts new chats with Web on or off', async () => {
    render(<SettingsScreen />);
    fireEvent.click(screen.getByRole('switch', { name: 'Start new chats with Web on' }));
    await waitFor(() => {
      expect(status('Personalization').textContent).toBe('New chats will start with Web on.');
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({ webSearchDefault: true });
  });

  it('links to the Memory page', () => {
    render(<SettingsScreen />);
    expect(
      within(section('Personalization'))
        .getByRole('link', { name: 'Memory page' })
        .getAttribute('href'),
    ).toBe('/memory');
  });

  it('keeps changes saved at the same time', async () => {
    let finishLanguage: (value: Preferences) => void = () => undefined;
    api.updatePreferences.mockImplementationOnce(
      () =>
        new Promise<Preferences>((resolve) => {
          finishLanguage = resolve;
        }),
    );
    render(<SettingsScreen />);
    const language = screen.getByRole('combobox', { name: 'Answer language' });
    fireEvent.change(language, { target: { value: 'ta' } });
    // It shows at once, before the server has answered.
    expect((language as HTMLSelectElement).value).toBe('ta');
    // The style is saved while the language is still on its way; the language's answer,
    // which does not know the new style, must not undo it.
    fireEvent.click(screen.getByRole('radio', { name: /^Detailed/u }));
    await waitFor(() => {
      expect(account.get()?.preferences.responseStyle).toBe('detailed');
    });
    finishLanguage({ ...PREFERENCES, preferredLanguage: 'ta' });
    await waitFor(() => {
      expect(account.get()?.preferences.preferredLanguage).toBe('ta');
    });
    expect(account.get()?.preferences.responseStyle).toBe('detailed');
  });
});

describe('SettingsScreen: models', () => {
  it('chooses the default model; one the user may not choose says why', async () => {
    render(<SettingsScreen />);
    const select = screen.getByRole('combobox', { name: 'Default model for new chats' });
    await waitFor(() => {
      expect((select as HTMLSelectElement).disabled).toBe(false);
    });
    const gemini = within(select).getByRole<HTMLOptionElement>('option', {
      name: 'gemini-2.5-flash · Google (May train on chats; you haven’t opted in)',
    });
    expect(gemini.disabled).toBe(true);

    fireEvent.change(select, { target: { value: GROQ.id } });
    await waitFor(() => {
      expect(status('Models').textContent).toBe('Default model saved.');
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({ defaultModel: GROQ.id });
  });

  it('offers to load the models again when they could not be loaded', async () => {
    chatApi.fetchModels.mockRejectedValueOnce(new Error('offline'));
    render(<SettingsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLSelectElement>('combobox', { name: 'Default model for new chats' })
          .disabled,
      ).toBe(false);
    });
    expect(chatApi.fetchModels).toHaveBeenCalledTimes(2);
  });
});

describe('SettingsScreen: privacy', () => {
  const optIn = () =>
    screen.getByRole('switch', { name: 'Let providers that may train on my chats answer' });

  it('opts in to providers that may train on chats', async () => {
    render(<SettingsScreen />);
    await screen.findByRole('option', { name: /^gemini-2\.5-flash/u });
    expect(optIn().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(optIn());
    await waitFor(() => {
      expect(status('Privacy & data').textContent).toBe(
        'Providers that may train on your chats can now answer.',
      );
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({ allowTrainingProviders: true });
  });

  it('opting out sends a default model that may train back to Auto', async () => {
    account.set({
      ...ME,
      preferences: { ...PREFERENCES, allowTrainingProviders: true, defaultModel: GEMINI.id },
    });
    chatApi.fetchModels.mockResolvedValue({ models: [GROQ, { ...GEMINI, blocked: null }] });
    render(<SettingsScreen />);
    await screen.findByRole('option', { name: 'gemini-2.5-flash · Google' });
    fireEvent.click(optIn());
    await waitFor(() => {
      expect(status('Privacy & data').textContent).toBe(
        'Only providers that don’t train on your chats will answer. Your default model is Auto again.',
      );
    });
    expect(api.updatePreferences).toHaveBeenCalledWith({
      allowTrainingProviders: false,
      defaultModel: 'auto',
    });
  });

  it('says when the choice changes nothing: no such model, or not in this region', async () => {
    chatApi.fetchModels.mockResolvedValue({ models: [GROQ] });
    render(<SettingsScreen />);
    expect(await screen.findByText(/No model of this kind is set up right now/u)).toBeTruthy();
    cleanup();

    chatApi.fetchModels.mockResolvedValue({ models: [GROQ, { ...GEMINI, blocked: 'region' }] });
    render(<SettingsScreen />);
    expect(await screen.findByText(/aren’t offered in your region/u)).toBeTruthy();
  });
});

describe('SettingsScreen: page', () => {
  it('links to each section, and waits for the account before showing settings', () => {
    account.set(null as unknown as MeResponse);
    render(<SettingsScreen />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['#profile', '#personalization', '#models', '#privacy', '#security']);
    expect(screen.getByText('Loading your settings…')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Profile' })).toBeNull();
  });
});
