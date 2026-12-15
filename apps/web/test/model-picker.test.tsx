// @vitest-environment happy-dom
import type { ModelOption } from '@nexus/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchModels: vi.fn() }));
vi.mock('@/lib/chat/api', () => api);

/** An hour ahead, so the reset is never past: "at …", or late at night "tomorrow at …". */
const SOON = new Date(Date.now() + 3_600_000).toISOString();

const READY: ModelOption = {
  id: 'groq:openai/gpt-oss-120b',
  name: 'gpt-oss-120b',
  provider: 'groq',
  providerName: 'Groq',
  contextWindow: 131_072,
  vision: false,
  mayTrain: false,
  status: 'ready',
  availableAt: null,
  answersLeft: 80,
  blocked: null,
};
const LIMITED: ModelOption = {
  ...READY,
  id: 'groq:openai/gpt-oss-20b',
  name: 'gpt-oss-20b',
  status: 'limited',
  availableAt: SOON,
  answersLeft: 0,
};
const BLOCKED: ModelOption = {
  ...READY,
  id: 'gemini:gemini-4-hydrogen',
  name: 'Gemini 4 Hydrogen',
  provider: 'gemini',
  providerName: 'Google',
  contextWindow: 1_048_576,
  vision: true,
  mayTrain: true,
  answersLeft: null,
  blocked: 'no_consent',
};

/** A fresh picker module each time: it remembers the last list it loaded. */
async function showPicker(value: string) {
  const { ModelPicker } = await import('@/components/chat/model-picker');
  const onChange = vi.fn();
  render(<ModelPicker value={value} onChange={onChange} />);
  return onChange;
}

function openMenu(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
}

// The first load compiles the picker and its menus, which takes seconds on a busy computer:
// done once here, with time of its own, so each test's fresh copy only runs compiled code.
// When every test file starts at once it waits its turn to compile: over 60 s at times.
beforeAll(async () => {
  await import('@/components/chat/model-picker');
}, 120_000);

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  cleanup();
});

describe('ModelPicker', () => {
  it("lists Auto and each model, with its health, what's left today, and why it can't be chosen", async () => {
    api.fetchModels.mockResolvedValue({ models: [READY, LIMITED, BLOCKED] });
    await showPicker('auto');

    openMenu('Model: Auto');

    const ready = await screen.findByRole('menuitemradio', { name: /gpt-oss-120b/ });
    expect(ready.textContent).toContain('Groq · 131K context');
    expect(ready.textContent).toContain('~80 answers left today');
    expect(screen.getByRole('menuitemradio', { name: /^Auto/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByRole('menuitemradio', { name: /gpt-oss-20b/ }).textContent).toMatch(
      /Back (tomorrow )?at /,
    );

    const blocked = screen.getByRole('menuitemradio', { name: /Gemini 4 Hydrogen/ });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(blocked.textContent).toContain('Opt-in');
    expect(blocked.textContent).toContain('Google · 1M context · reads images');
    expect(blocked.textContent).toContain('May train on chats; you haven’t opted in');
    // Where to opt in, since it can't be done here.
    const optIn = screen.getByRole('menuitem', { name: /^Opt in to models that may train/ });
    expect(optIn.getAttribute('href')).toBe('/settings#privacy');
    expect(screen.getByText(/Free quotas are shared by everyone/)).toBeTruthy();
  });

  it('offers no way to opt in when no model waits for it', async () => {
    // Switched off by an administrator: opting in wouldn't help.
    const off: ModelOption = {
      ...LIMITED,
      id: 'groq:off',
      name: 'Off model',
      blocked: 'switched_off',
    };
    api.fetchModels.mockResolvedValue({ models: [READY, off] });
    await showPicker('auto');
    openMenu('Model: Auto');
    await screen.findByRole('menuitemradio', { name: /gpt-oss-120b/ });
    expect(screen.queryByRole('menuitem', { name: /^Opt in/ })).toBeNull();
  });

  it('chooses a model, but not one the user may not use', async () => {
    api.fetchModels.mockResolvedValue({ models: [READY, BLOCKED] });
    const onChange = await showPicker('auto');
    openMenu('Model: Auto');

    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Gemini 4 Hydrogen/ }));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('menuitemradio', { name: /gpt-oss-120b/ }));
    expect(onChange).toHaveBeenCalledWith('groq:openai/gpt-oss-120b');
  });

  it('names the chosen model on its button before the list loads', async () => {
    await showPicker('workers-ai:@cf/openai/gpt-oss-20b');
    expect(screen.getByRole('button', { name: 'Model: gpt-oss-20b · Cloudflare' })).toBeTruthy();
    expect(api.fetchModels).not.toHaveBeenCalled();
  });

  it('offers to try again when the list does not load', async () => {
    api.fetchModels
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ models: [READY] });
    await showPicker('auto');
    openMenu('Model: Auto');

    expect(await screen.findByText('The models couldn’t be loaded.')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Try again' }));

    expect(await screen.findByRole('menuitemradio', { name: /gpt-oss-120b/ })).toBeTruthy();
    expect(screen.queryByText('The models couldn’t be loaded.')).toBeNull();
    expect(api.fetchModels).toHaveBeenCalledTimes(2);
  });
});
