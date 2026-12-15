// @vitest-environment happy-dom
import type { MeResponse, MemoryItem } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryScreen } from '@/components/memory/memory-screen';
import type * as ApiModule from '@/lib/api';
import { ApiError } from '@/lib/api';
import type * as MemoriesModule from '@/lib/memories';

const memories = vi.hoisted(() => ({
  fetchMemories: vi.fn(),
  updateMemory: vi.fn(),
  forgetMemory: vi.fn(),
  forgetEverything: vi.fn(),
}));
vi.mock('@/lib/memories', async (importOriginal) => ({
  ...(await importOriginal<typeof MemoriesModule>()),
  ...memories,
}));
const api = vi.hoisted(() => ({ updatePreferences: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  ...api,
}));

const preferences = {
  customInstructions: '',
  responseStyle: 'balanced',
  preferredLanguage: 'und',
  defaultModel: 'auto',
  memoryEnabled: true,
  memoryAutoExtract: true,
  webSearchDefault: false,
  allowTrainingProviders: false,
  theme: 'system',
} as const;
const setMe = vi.fn();
vi.mock('@/components/auth/auth-provider', () => ({
  useAuth: () => ({
    state: { status: 'signed_in', me: { preferences } as unknown as MeResponse },
    setMe,
  }),
}));

const item = (id: string, kind: MemoryItem['kind'], content: string): MemoryItem => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  kind,
  content,
  pinned: false,
  createdAt: '2026-12-10T08:00:00.000Z',
  lastUsedAt: null,
  uses: 0,
  expiresAt: null,
});
const UNITS = item('a1', 'preference', 'Prefers metric units');
const DOG = item('a2', 'fact', 'Has a dog named Bruno');
const MOVE = item('a3', 'episodic', 'Is moving to Berlin in March 2027');

beforeEach(() => {
  memories.fetchMemories.mockResolvedValue({ memories: [UNITS, DOG, MOVE], limit: 500 });
});

afterEach(() => {
  cleanup();
});

describe('MemoryScreen', () => {
  it('lists the memories by kind, and finds them by their words', async () => {
    render(<MemoryScreen />);

    const preferencesGroup = await screen.findByRole('region', { name: 'Preferences' });
    expect(within(preferencesGroup).getByText('Prefers metric units')).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'About you' })).getByText('Has a dog named Bruno'),
    ).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Events and plans' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Instructions' })).toBeNull();
    expect(screen.getByText('3 of 500')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search memories' }), {
      target: { value: 'dog' },
    });
    expect(screen.queryByText('Prefers metric units')).toBeNull();
    expect(screen.getByText('Has a dog named Bruno')).toBeTruthy();
  });

  it('pins and forgets a memory, at once', async () => {
    memories.updateMemory.mockResolvedValue({ ...DOG, pinned: true });
    memories.forgetMemory.mockResolvedValue(undefined);
    render(<MemoryScreen />);
    const row = (await screen.findByText('Has a dog named Bruno')).closest('li');
    if (!row) throw new Error('No row');

    fireEvent.click(within(row).getByRole('button', { name: 'Pin' }));
    await waitFor(() => {
      expect(within(row).getByRole('button', { name: 'Pin' }).getAttribute('aria-pressed')).toBe(
        'true',
      );
    });
    expect(memories.updateMemory).toHaveBeenCalledWith(DOG.id, { pinned: true });

    fireEvent.click(within(row).getByRole('button', { name: 'Forget' }));
    await waitFor(() => {
      expect(screen.queryByText('Has a dog named Bruno')).toBeNull();
    });
    expect(memories.forgetMemory).toHaveBeenCalledWith(DOG.id);
    expect(screen.getByRole('status').textContent).toBe('Forgotten.');
  });

  it('shows why an edit was refused, and keeps the memory as it was', async () => {
    memories.updateMemory.mockRejectedValue(
      new ApiError(400, {
        code: 'bad_request',
        message: 'A memory can’t hold passwords, codes, keys or tokens.',
        traceId: 't',
        retryable: false,
      }),
    );
    render(<MemoryScreen />);
    const row = (await screen.findByText('Prefers metric units')).closest('li');
    if (!row) throw new Error('No row');

    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const field = within(row).getByRole('textbox', { name: 'Edit the memory' });
    fireEvent.change(field, { target: { value: 'My password is hunter2' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));

    expect(
      await within(row).findByText('A memory can’t hold passwords, codes, keys or tokens.'),
    ).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(within(row).getByText('Prefers metric units')).toBeTruthy();
  });

  it('forgets everything only once confirmed', async () => {
    memories.forgetEverything.mockResolvedValue(3);
    render(<MemoryScreen />);
    await screen.findByText('Prefers metric units');

    fireEvent.click(screen.getByRole('button', { name: 'Forget everything' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/forget all 3 memories/)).toBeTruthy();
    expect(memories.forgetEverything).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Forget everything' }));

    expect(await screen.findByText('Nothing remembered yet')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Forgot 3 memories.');
  });

  it('switches memory off, and remembering with it', async () => {
    api.updatePreferences.mockResolvedValue({ ...preferences, memoryEnabled: false });
    render(<MemoryScreen />);
    await screen.findByText('Prefers metric units');

    fireEvent.click(screen.getByRole('switch', { name: 'Use memories in answers' }));

    await waitFor(() => {
      expect(api.updatePreferences).toHaveBeenCalledWith({ memoryEnabled: false });
    });
    expect(setMe).toHaveBeenCalledWith(
      expect.objectContaining({
        preferences: expect.objectContaining({ memoryEnabled: false }) as unknown,
      }),
    );
  });

  it('offers to try again when the memories do not load', async () => {
    memories.fetchMemories.mockRejectedValueOnce(new Error('offline'));
    render(<MemoryScreen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Prefers metric units')).toBeTruthy();
  });

  it('starts with the search the palette found a memory by', async () => {
    render(<MemoryScreen initialQuery="dog" />);

    expect(await screen.findByText('Has a dog named Bruno')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search memories' }).value).toBe(
      'dog',
    );
    expect(screen.queryByText('Prefers metric units')).toBeNull();
  });
});
