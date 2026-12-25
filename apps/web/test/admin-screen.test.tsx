// @vitest-environment happy-dom
import type { AdminModel, AdminOverview, ErrorBody } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminScreen } from '@/components/admin/admin-screen';
import type * as AdminModule from '@/lib/admin';
import { ApiError } from '@/lib/api';

const admin = vi.hoisted(() => ({ fetchAdminOverview: vi.fn(), switchModel: vi.fn() }));
vi.mock('@/lib/admin', async (importOriginal) => ({
  ...(await importOriginal<typeof AdminModule>()),
  ...admin,
}));
// The status card reads the shared health check, which the app shell provides (e2e/admin.spec.ts
// checks it on the page); here it stands in as its region alone.
vi.mock('@/components/status/status-panel', () => ({
  StatusPanel: () => <section aria-label="System status" />,
}));

const MB = 1024 * 1024;

const model = (changes: Partial<AdminModel>): AdminModel => ({
  id: 'groq:openai/gpt-oss-120b',
  name: 'GPT-OSS 120B',
  provider: 'groq',
  providerName: 'Groq',
  configured: true,
  enabled: true,
  switchedAt: null,
  breaker: 'closed',
  successRate: 0.95,
  latencyMs: 420,
  headroom: 0.5,
  exhaustedUntil: null,
  ...changes,
});

function overview(changes: Partial<AdminOverview> = {}): AdminOverview {
  return {
    models: [
      model({}),
      model({
        id: 'workers-ai:@cf/openai/gpt-oss-20b',
        name: 'GPT-OSS 20B',
        provider: 'workers-ai',
        providerName: 'Workers AI',
        breaker: 'open',
        successRate: null,
        latencyMs: null,
        headroom: 0.1,
      }),
      model({ id: 'gemini:flash', name: 'Gemini Flash', enabled: false, configured: false }),
    ],
    capacityLeft: 0.42,
    stats: {
      days: 7,
      models: [
        {
          provider: 'groq',
          model: 'groq:openai/gpt-oss-120b',
          requests: 1_200,
          errors: 30,
          p50LatencyMs: 400,
          p95LatencyMs: 1_800,
        },
        {
          provider: 'workers-ai',
          model: 'embeddinggemma-2@512',
          requests: 8,
          errors: 8,
          p50LatencyMs: null,
          p95LatencyMs: null,
        },
      ],
    },
    database: { bytes: 48 * MB, limitBytes: 500 * MB },
    evaluations: [
      {
        id: 'agent-tasks',
        name: 'Agent tasks',
        date: '2026-12-13',
        report: 'packages/eval/reports/agent-tasks-2026-12-13.md',
        measures: [{ label: 'Tasks that succeeded', value: '34/37 (91.9%)' }],
      },
    ],
    ...changes,
  };
}

const body = (code: ErrorBody['code'], message: string): ErrorBody => ({
  code,
  message,
  traceId: 't',
  retryable: false,
});

beforeEach(() => {
  admin.fetchAdminOverview.mockResolvedValue(overview());
  admin.switchModel.mockImplementation((change: unknown) => Promise.resolve(change));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function ready() {
  render(<AdminScreen />);
  return screen.findByRole('region', { name: 'Models' });
}

/** The models list's row at `index`. */
function modelRow(index: number): HTMLElement {
  const row = screen.getAllByRole('listitem')[index];
  if (row === undefined) throw new Error(`No row ${String(index)}`);
  return row;
}

const useSwitch = (name: string) => screen.getByRole('switch', { name });

describe('AdminScreen', () => {
  it('shows every model with its state in words, its numbers and a switch', async () => {
    render(<AdminScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'Admin' })).toBeDefined();
    expect(screen.getByText('Loading the admin page…')).toBeDefined();

    const models = await screen.findByRole('region', { name: 'Models' });
    expect(admin.fetchAdminOverview).toHaveBeenCalledTimes(1);
    expect(admin.fetchAdminOverview.mock.calls[0]?.[0]).toBe(7);

    const total = within(models).getByRole('meter', {
      name: 'Free allowance left today, all models',
    });
    expect(total.getAttribute('aria-valuenow')).toBe('42');
    expect(total.getAttribute('aria-valuetext')).toBe('42%');

    const rows = within(models).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const [groq, workers, gemini] = rows as [HTMLElement, HTMLElement, HTMLElement];

    const on = within(groq).getByRole('switch', { name: 'GPT-OSS 120B' });
    expect(on.getAttribute('aria-checked')).toBe('true');
    expect(on.getAttribute('aria-describedby')).not.toBeNull();
    const described = document.getElementById(on.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toBe('Answering');
    expect(within(groq).getByText('95%')).toBeDefined();
    expect(within(groq).getByText('420 ms')).toBeDefined();
    const allowance = within(groq).getByRole('meter', {
      name: 'GPT-OSS 120B: free allowance left today',
    });
    expect(allowance.getAttribute('aria-valuenow')).toBe('50');

    expect(within(workers).getByText('Failing: tried again soon')).toBeDefined();
    expect(within(workers).getByText('None yet')).toBeDefined();
    expect(within(workers).getByText('–')).toBeDefined();
    expect(
      within(workers)
        .getByRole('meter', { name: 'GPT-OSS 20B: free allowance left today' })
        .getAttribute('aria-valuenow'),
    ).toBe('10');
    // Running low is said in words, not by the bar's colour alone.
    expect(within(workers).getAllByText('10%, running low')).toHaveLength(1);
    expect(
      within(workers)
        .getByRole('meter', { name: 'GPT-OSS 20B: free allowance left today' })
        .getAttribute('aria-valuetext'),
    ).toBe('10%, running low');
    expect(within(groq).getByText('50%')).toBeDefined();

    // Switched off comes before the missing key.
    expect(within(gemini).getByText('Switched off')).toBeDefined();
    expect(useSwitch('Gemini Flash').getAttribute('aria-checked')).toBe('false');
  });

  it("lists each model's calls, errors and latency, by name where the registry has one", async () => {
    await ready();
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows.map((row) => row.textContent)).toEqual([
      'ModelCallsErrorsp50p95',
      'GPT-OSS 120B1,20030 (3%)400 ms1.8 s',
      'embeddinggemma-2@51288 (100%)––',
    ]);
    expect(screen.getByRole('region', { name: 'Calls by model' }).tabIndex).toBe(0);
  });

  it('says so when no model was called in the span', async () => {
    admin.fetchAdminOverview.mockResolvedValue(overview({ stats: { days: 7, models: [] } }));
    await ready();
    expect(screen.getByText('No model was called in this time.')).toBeDefined();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('loads the calls again over another span, and marks the one shown', async () => {
    await ready();
    const span = screen.getByRole('group', { name: 'Over' });
    const week = within(span).getByRole('button', { name: '7 days' });
    expect(week.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(week);
    expect(admin.fetchAdminOverview).toHaveBeenCalledTimes(1);

    fireEvent.click(within(span).getByRole('button', { name: '30 days' }));
    expect(screen.getByText('Loading the admin page…')).toBeDefined();
    await screen.findByRole('region', { name: 'Models' });
    expect(admin.fetchAdminOverview.mock.calls.map((call: unknown[]) => call[0])).toEqual([7, 30]);
    const month = within(screen.getByRole('group', { name: 'Over' })).getByRole('button', {
      name: '30 days',
    });
    expect(month.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Last day' }));
    await screen.findByRole('region', { name: 'Models' });
    expect(admin.fetchAdminOverview.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      7, 30, 1,
    ]);
  });

  it('ignores a load it cancelled, as React does in development', async () => {
    // The first load is cancelled at once by StrictMode's second run; the second never ends.
    admin.fetchAdminOverview.mockImplementation(
      (_days: number, { signal }: { signal: AbortSignal }) =>
        new Promise<AdminOverview>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    render(
      <StrictMode>
        <AdminScreen />
      </StrictMode>,
    );
    expect(admin.fetchAdminOverview).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Loading the admin page…')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops loading when the page is left', () => {
    admin.fetchAdminOverview.mockReturnValue(new Promise<AdminOverview>(() => undefined));
    render(<AdminScreen />);
    const options = admin.fetchAdminOverview.mock.calls[0]?.[1] as { signal: AbortSignal };
    expect(options.signal.aborted).toBe(false);
    cleanup();
    expect(options.signal.aborted).toBe(true);
  });

  it('shows how full the database is, and says when it is nearly full', async () => {
    await ready();
    const database = screen.getByRole('region', { name: 'Database' });
    const meter = within(database).getByRole('meter', { name: 'Database size' });
    expect(meter.getAttribute('aria-valuenow')).toBe('10');
    expect(meter.getAttribute('aria-valuetext')).toBe('48.0 MB of 500.0 MB');
    expect(within(database).getByText('48.0 MB of 500.0 MB (10%)')).toBeDefined();
    expect(within(database).queryByText('Nearly full')).toBeNull();
    cleanup();

    admin.fetchAdminOverview.mockResolvedValue(
      overview({ database: { bytes: 400 * MB, limitBytes: 500 * MB } }),
    );
    await ready();
    const near = screen.getByRole('region', { name: 'Database' });
    expect(within(near).getByText('Nearly full')).toBeDefined();
    expect(within(near).getByRole('meter').getAttribute('aria-valuetext')).toBe(
      '400.0 MB of 500.0 MB, Nearly full',
    );
    cleanup();

    admin.fetchAdminOverview.mockResolvedValue(
      overview({ database: { bytes: 600 * MB, limitBytes: 500 * MB } }),
    );
    await ready();
    const full = screen.getByRole('region', { name: 'Database' });
    expect(within(full).getByText('Full')).toBeDefined();
    expect(within(full).getByRole('meter').getAttribute('aria-valuenow')).toBe('100');
  });

  it('shows the API status card to an administrator, and not before the page has loaded', async () => {
    admin.fetchAdminOverview.mockReturnValue(new Promise<AdminOverview>(() => undefined));
    render(<AdminScreen />);
    expect(screen.queryByRole('region', { name: 'System status' })).toBeNull();
    cleanup();

    admin.fetchAdminOverview.mockResolvedValue(overview());
    render(<AdminScreen />);
    expect(await screen.findByRole('region', { name: 'System status' })).toBeDefined();
  });

  it('lists the latest evaluations with their measures and reports', async () => {
    await ready();
    const evaluations = screen.getByRole('region', { name: 'Latest evaluations' });
    expect(within(evaluations).getByRole('heading', { name: 'Agent tasks' })).toBeDefined();
    expect(within(evaluations).getByText('Tasks that succeeded')).toBeDefined();
    expect(within(evaluations).getByText('34/37 (91.9%)')).toBeDefined();
    expect(
      within(evaluations).getByText('packages/eval/reports/agent-tasks-2026-12-13.md'),
    ).toBeDefined();
    expect(within(evaluations).getByText(/Run on 2026-12-13/)).toBeDefined();
  });

  it('asks before switching a model off, and leaves it on when cancelled', async () => {
    await ready();
    fireEvent.click(useSwitch('GPT-OSS 120B'));
    const dialog = screen.getByRole('alertdialog', { name: 'Switch off GPT-OSS 120B?' });
    expect(admin.switchModel).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(admin.switchModel).not.toHaveBeenCalled();
    expect(useSwitch('GPT-OSS 120B').getAttribute('aria-checked')).toBe('true');
  });

  it('switches a model off once confirmed, and says what happens to chats', async () => {
    let finish: () => void = () => undefined;
    admin.switchModel.mockImplementation(
      (change: unknown) =>
        new Promise((resolve) => {
          finish = () => {
            resolve(change);
          };
        }),
    );
    await ready();
    fireEvent.click(useSwitch('GPT-OSS 120B'));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    expect(admin.switchModel).toHaveBeenCalledWith({
      modelId: 'groq:openai/gpt-oss-120b',
      enabled: false,
    });
    // It stays open, and nothing else can be switched, until the server has it: Esc included.
    expect(dialog.getAttribute('data-state')).toBe('open');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('alertdialog').getAttribute('data-state')).toBe('open');
    const busy = within(dialog).getByRole('button', { name: 'Switching off…' });
    expect(busy.hasAttribute('disabled')).toBe(true);
    // Behind the modal, out of the accessibility tree.
    const other = screen.getByRole('switch', { name: 'GPT-OSS 20B', hidden: true });
    expect(other.hasAttribute('disabled')).toBe(true);

    finish();
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(useSwitch('GPT-OSS 120B').getAttribute('aria-checked')).toBe('false');
    expect(useSwitch('GPT-OSS 20B').hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('status').textContent).toBe(
      'GPT-OSS 120B is switched off. Chats that chose it get another model.',
    );
    const row = modelRow(0);
    expect(within(row).getByText('Switched off')).toBeDefined();
    expect(admin.fetchAdminOverview).toHaveBeenCalledTimes(1);
  });

  it('switches a model on at once, without asking', async () => {
    await ready();
    fireEvent.click(useSwitch('Gemini Flash'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(admin.switchModel).toHaveBeenCalledWith({ modelId: 'gemini:flash', enabled: true });
    await waitFor(() => {
      expect(useSwitch('Gemini Flash').getAttribute('aria-checked')).toBe('true');
    });
    expect(screen.getByRole('status').textContent).toBe('Gemini Flash is on again.');
    const row = modelRow(2);
    expect(within(row).getByText('No key set up')).toBeDefined();
  });

  it("shows the server's reason when a switch is refused, and leaves the model as it was", async () => {
    const keepOne = 'Keep at least one model on: with none, nobody can chat.';
    admin.switchModel.mockRejectedValue(new ApiError(409, body('conflict', keepOne)));
    await ready();
    fireEvent.click(useSwitch('GPT-OSS 120B'));
    fireEvent.click(screen.getByRole('button', { name: 'Switch off' }));
    expect((await screen.findByRole('alert')).textContent).toBe(keepOne);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(useSwitch('GPT-OSS 120B').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('');

    // The next try clears it.
    admin.switchModel.mockResolvedValue({ modelId: 'gemini:flash', enabled: true });
    fireEvent.click(useSwitch('Gemini Flash'));
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('says a switch failed when the server never answered', async () => {
    admin.switchModel.mockRejectedValue(new ApiError(0, null, 'Network down'));
    await ready();
    fireEvent.click(useSwitch('Gemini Flash'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Gemini Flash couldn’t be switched. Try again.',
    );
    expect(useSwitch('Gemini Flash').getAttribute('aria-checked')).toBe('false');
  });

  it('tells anyone else the page is for administrators', async () => {
    admin.fetchAdminOverview.mockRejectedValue(
      new ApiError(403, body('forbidden', 'This is for administrators only.')),
    );
    render(<AdminScreen />);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This page is for administrators. Your account isn’t one.',
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Models' })).toBeNull();
  });

  it('offers to try again when the page fails to load, a missing second factor included', async () => {
    admin.fetchAdminOverview.mockRejectedValueOnce(
      new ApiError(403, body('second_factor_required', 'Enter your code.')),
    );
    render(<AdminScreen />);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The admin page couldn’t be loaded.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Loading the admin page…')).toBeDefined();
    await screen.findByRole('region', { name: 'Models' });
    expect(admin.fetchAdminOverview).toHaveBeenCalledTimes(2);
  });
});
