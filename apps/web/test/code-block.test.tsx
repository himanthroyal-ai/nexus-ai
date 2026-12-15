// @vitest-environment happy-dom
import { SANDBOX_LIMITS, type OutputChunk } from '@/lib/sandbox/protocol';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUN_CONSENT_KEY } from '@/components/chat/code-block';
import { Markdown } from '@/components/chat/markdown';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { RunHandlers, RunResult } from '@/lib/sandbox/client';

interface Call {
  readonly request: { language: string; code: string; files?: readonly { name: string }[] };
  readonly handlers: RunHandlers;
  readonly signal: AbortSignal | undefined;
  readonly finish: (result: RunResult) => void;
}
const calls: Call[] = [];
const client = vi.hoisted(() => ({
  runCode: vi.fn(),
}));
vi.mock('@/lib/sandbox/client', () => client);

const ANSWER = [
  'Try these:',
  '',
  '```python',
  'print("hi")',
  '```',
  '',
  '```js',
  'console.log(1)',
  '```',
  '',
  '```ts',
  'const x: number = 1;',
  '```',
].join('\n');

function show(streaming = false) {
  return render(
    <TooltipProvider>
      <Markdown text={ANSWER} streaming={streaming} />
    </TooltipProvider>,
  );
}

const blocks = () => Array.from(document.querySelectorAll<HTMLElement>('.code-block'));
const inBlock = (n: number) => {
  const block = blocks()[n];
  if (!block) throw new Error(`no block ${String(n)}`);
  return within(block);
};
const lastCall = () => {
  const call = calls.at(-1);
  if (!call) throw new Error('not run');
  return call;
};

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  client.runCode.mockImplementation(
    (request: Call['request'], handlers: RunHandlers, signal?: AbortSignal) =>
      new Promise<RunResult>((finish) => {
        calls.push({ request, handlers, signal, finish });
      }),
  );
});

afterEach(() => {
  cleanup();
});

describe('code blocks in an answer', () => {
  it('offer Run for Python and JavaScript, only once the answer is finished', () => {
    const { rerender } = show(true);
    expect(screen.queryByRole('button', { name: /^Run this/ })).toBeNull();
    rerender(
      <TooltipProvider>
        <Markdown text={ANSWER} />
      </TooltipProvider>,
    );
    expect(inBlock(0).getByRole('button', { name: 'Run this Python' })).toBeTruthy();
    expect(inBlock(1).getByRole('button', { name: 'Run this JavaScript' })).toBeTruthy();
    expect(inBlock(2).queryByRole('button', { name: /^Run this/ })).toBeNull();
    // Every block can still be copied.
    expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(3);
  });

  it('ask before the first run, and run nothing if the person says no', async () => {
    show();
    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Run code in your browser?' });
    expect(dialog.textContent).toContain('can’t use the internet, your account or this page');
    expect(dialog.textContent).toContain('Python downloads about 13 MB the first time');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(client.runCode).not.toHaveBeenCalled();
    expect(localStorage.getItem(RUN_CONSENT_KEY)).toBeNull();

    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run code' }));
    expect(lastCall().request).toEqual({ language: 'python', code: 'print("hi")', files: [] });
    expect(localStorage.getItem(RUN_CONSENT_KEY)).toBe('1');

    // Remembered on this device.
    fireEvent.click(inBlock(1).getByRole('button', { name: 'Run this JavaScript' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(lastCall().request.language).toBe('javascript');
  });

  it('show the run as it goes, and how it ended', async () => {
    localStorage.setItem(RUN_CONSENT_KEY, '1');
    show();
    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    const status = () => inBlock(0).getByRole('status');
    expect(status().textContent).toBe('Starting…');
    act(() => {
      lastCall().handlers.onLoading?.('python');
    });
    expect(status().textContent).toBe('Starting Python… The first run downloads about 13 MB.');
    act(() => {
      lastCall().handlers.onRunning?.();
    });
    expect(status().textContent).toBe('Running…');
    const chunks: OutputChunk[] = [
      { stream: 'stdout', text: 'one\n' },
      { stream: 'stderr', text: 'careful\n' },
    ];
    act(() => {
      lastCall().handlers.onOutput?.(chunks);
      lastCall().handlers.onOutput?.([{ stream: 'stderr', text: 'still\n' }]);
    });
    const output = inBlock(0).getByLabelText('Output');
    expect(output.textContent).toBe('one\ncareful\nstill\n');
    expect(output.querySelector('.code-run-stderr')?.textContent).toBe('careful\nstill\n');
    // While it runs, Run is Stop, and no file can be given.
    expect(inBlock(0).getByRole('button', { name: 'Give the code a file' })).toHaveProperty(
      'disabled',
      true,
    );

    await act(async () => {
      lastCall().finish({ outcome: 'ok', value: '42', ms: 1_234, truncated: true });
      await Promise.resolve();
    });
    expect(status().textContent).toBe(
      `Ran in 1.2 s. Output past ${SANDBOX_LIMITS.outputChars.toLocaleString('en')} characters was left out.`,
    );
    expect(inBlock(0).getByLabelText('Output').textContent).toBe('one\ncareful\nstill\n→ 42');

    fireEvent.click(inBlock(0).getByRole('button', { name: 'Clear' }));
    expect(inBlock(0).queryByRole('status')).toBeNull();
  });

  it.each([
    [
      { outcome: 'error', error: 'Traceback…\nNameError: x', ms: 5, truncated: false },
      'Stopped with an error after 5 ms.',
      'Traceback…\nNameError: x',
    ],
    [
      { outcome: 'timeout', ms: 0, truncated: false },
      'Stopped: code can run for 30 seconds.',
      null,
    ],
    [{ outcome: 'stopped', ms: 0, truncated: false }, 'Stopped.', null],
    [
      { outcome: 'failed', error: 'The runtime took too long to load.', ms: 0, truncated: false },
      'Couldn’t run the code: The runtime took too long to load.',
      null,
    ],
    [{ outcome: 'ok', ms: 3, truncated: false }, 'Ran in 3 ms, with no output.', null],
  ] as const)('say how a run ended: %o', async (result, said, shown) => {
    localStorage.setItem(RUN_CONSENT_KEY, '1');
    show();
    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    await act(async () => {
      lastCall().finish(result);
      await Promise.resolve();
    });
    expect(inBlock(0).getByRole('status').textContent).toBe(said);
    if (shown === null) expect(inBlock(0).queryByLabelText('Output')).toBeNull();
    else expect(inBlock(0).getByLabelText('Output').textContent).toBe(shown);
  });

  it('stop a run when asked, or when the answer goes away', async () => {
    localStorage.setItem(RUN_CONSENT_KEY, '1');
    const { unmount } = show();
    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    const first = lastCall();
    fireEvent.click(inBlock(0).getByRole('button', { name: 'Stop the code' }));
    expect(first.signal?.aborted).toBe(true);
    await act(async () => {
      first.finish({ outcome: 'stopped', ms: 0, truncated: false });
      await Promise.resolve();
    });
    expect(inBlock(0).getByRole('status').textContent).toBe('Stopped.');

    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    const second = lastCall();
    unmount();
    expect(second.signal?.aborted).toBe(true);
  });

  it('give the code files to read, within the limits', async () => {
    localStorage.setItem(RUN_CONSENT_KEY, '1');
    show();
    const input = blocks()[0]?.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('no file input');
    const csv = new File(['a,b\n1,2\n'], 'C:\\fakepath\\sales.csv', { type: 'text/csv' });
    const big = new File([new Uint8Array(SANDBOX_LIMITS.fileBytes + 1)], 'big.csv');
    fireEvent.change(input, { target: { files: [csv, big] } });
    const list = await inBlock(0).findByRole('list', { name: 'Files for the code' });
    expect(list.textContent).toBe('sales.csv');
    expect(inBlock(0).getByRole('alert').textContent).toBe('big.csv is over 10 MB.');

    fireEvent.click(inBlock(0).getByRole('button', { name: 'Run this Python' }));
    const [given] = lastCall().request.files ?? [];
    expect(given?.name).toBe('sales.csv');

    await act(async () => {
      lastCall().finish({ outcome: 'ok', ms: 1, truncated: false });
      await Promise.resolve();
    });
    fireEvent.click(inBlock(0).getByRole('button', { name: 'Remove sales.csv' }));
    expect(inBlock(0).queryByRole('list', { name: 'Files for the code' })).toBeNull();
  });

  it('take up to 5 files, the largest 10 MB (Phase 10)', async () => {
    localStorage.setItem(RUN_CONSENT_KEY, '1');
    show();
    const input = blocks()[0]?.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('no file input');
    const largest = new File([new Uint8Array(SANDBOX_LIMITS.fileBytes)], 'f1.csv');
    const rest = [2, 3, 4, 5, 6].map((n) => new File(['a\n1\n'], `f${String(n)}.csv`));
    fireEvent.change(input, { target: { files: [largest, ...rest] } });
    const list = await inBlock(0).findByRole('list', { name: 'Files for the code' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['f1.csv', 'f2.csv', 'f3.csv', 'f4.csv', 'f5.csv']);
    expect(inBlock(0).getByRole('alert').textContent).toBe('Code can be given up to 5 files.');
  });
});
