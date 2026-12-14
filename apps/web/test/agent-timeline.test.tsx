// @vitest-environment happy-dom
import type { AnswerRun } from '@nexus/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentTimeline } from '@/components/chat/agent-timeline';
import { ApprovalCard } from '@/components/chat/approval-card';
import { AssistantMessage } from '@/components/chat/assistant-message';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ChatMessage, Decision } from '@/lib/chat/state';

afterEach(() => {
  cleanup();
});

const RUN = '00000000-0000-4000-8000-0000000000f1';

const calculated = {
  step: 0,
  kind: 'tool',
  tool: 'calculator',
  status: 'succeeded',
  summary: 'Calculated 0.175 * 4286 = 750.05',
  input: { expression: '0.175 * 4286' },
  output: { value: '750.05' },
  latencyMs: 4,
} as const;

const saving = {
  step: 1,
  kind: 'tool',
  tool: 'save_memory',
  status: 'awaiting_approval',
  action: 'Save to your memory: “Prefers green tea to coffee”',
  input: { content: 'Prefers green tea to coffee' },
} as const;

const ANSWER: ChatMessage = {
  id: 'a1',
  parentId: 'u1',
  role: 'assistant',
  content: '17.5% of 4,286 is 750.05.',
  status: 'complete',
  errorCode: null,
  model: 'groq:openai/gpt-oss-120b',
  provider: 'groq',
  inputTokens: 10,
  outputTokens: 2,
  latencyMs: 2300,
  createdAt: '2026-12-13T10:00:00.000Z',
  feedback: null,
  fallback: null,
  memories: [],
  forgottenMemories: 0,
  images: [],
  citations: [],
  checks: [],
  run: { id: RUN, status: 'succeeded', steps: [calculated] },
};

interface Shown {
  readonly streaming?: boolean;
  readonly busy?: boolean;
  readonly resuming?: Decision | 'carry_on' | null;
  readonly onDecide?: (decision: Decision) => void;
  readonly onCarryOn?: () => void;
}

function show(message: ChatMessage, options: Shown = {}) {
  render(
    <TooltipProvider>
      <AssistantMessage
        message={message}
        versions={[message]}
        streaming={options.streaming ?? false}
        busy={options.busy ?? false}
        onRegenerate={() => undefined}
        onSelectVersion={() => undefined}
        onRate={() => undefined}
        onDecide={options.onDecide ?? (() => undefined)}
        onCarryOn={options.onCarryOn ?? (() => undefined)}
        resuming={options.resuming ?? null}
      />
    </TooltipProvider>,
  );
}

describe('AgentTimeline', () => {
  it('sums up what the task did, and opens to each step with what it was given and found', () => {
    render(
      <AgentTimeline
        run={{
          id: RUN,
          status: 'succeeded',
          steps: [calculated, { step: 1, kind: 'check', status: 'succeeded' }],
        }}
      />,
    );
    const line = screen.getByText('Calculated · checked the answer');
    expect(line.closest('summary')?.textContent).toContain('2 steps');

    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Calculator, done · Calculated 0.175 * 4286 = 750.05took 4 ms'),
      'Check the answer, done',
    ]);
    const first = items[0];
    if (!first) throw new Error('The timeline lists no steps.');
    expect(within(first).getByLabelText('Input').textContent).toBe(
      '{\n  "expression": "0.175 * 4286"\n}',
    );
    expect(within(first).getByLabelText('Result').textContent).toBe('{\n  "value": "750.05"\n}');
  });

  it('says how many steps went wrong', () => {
    render(
      <AgentTimeline
        run={{
          id: RUN,
          status: 'succeeded',
          steps: [
            calculated,
            {
              step: 1,
              kind: 'tool',
              tool: 'weather',
              status: 'failed',
              error: 'There is no tool called “weather”.',
            },
          ],
        }}
      />,
    );
    expect(screen.getByText('· 1 step went wrong')).toBeTruthy();
    expect(screen.getByText('There is no tool called “weather”.')).toBeTruthy();
  });

  it('shows a task carried on here as working, not paused', () => {
    const paused: AnswerRun = { id: RUN, status: 'paused', steps: [calculated] };
    render(<AgentTimeline run={paused} streaming />);
    expect(screen.getByText('Working: calculated')).toBeTruthy();
    cleanup();
    render(<AgentTimeline run={paused} />);
    expect(screen.getByText('Paused: calculated')).toBeTruthy();
  });

  it('shows nothing for a task with no steps', () => {
    const { container } = render(<AgentTimeline run={{ id: RUN, status: 'running', steps: [] }} />);
    expect(container.textContent).toBe('');
  });
});

describe('ApprovalCard', () => {
  it('shows exactly what would be done, and asks to approve or deny it', () => {
    const onDecide = vi.fn();
    render(<ApprovalCard step={saving} deciding={null} disabled={false} onDecide={onDecide} />);

    const card = screen.getByRole('region', { name: 'Approve this?' });
    expect(
      within(card).getByText('Save to your memory: “Prefers green tea to coffee”'),
    ).toBeTruthy();
    expect(within(card).getByLabelText('Input').textContent).toContain(
      '"content": "Prefers green tea to coffee"',
    );
    const approve = within(card).getByRole('button', { name: 'Approve' });
    // A screen reader hears what is approved.
    expect(approve.getAttribute('aria-describedby')).toBe(
      within(card).getByText('Save to your memory: “Prefers green tea to coffee”').id,
    );

    fireEvent.click(approve);
    fireEvent.click(within(card).getByRole('button', { name: 'Deny' }));
    expect(onDecide.mock.calls).toEqual([['approve'], ['deny']]);
  });

  it('takes one decision at a time', () => {
    render(<ApprovalCard step={saving} deciding="approve" disabled={false} onDecide={vi.fn()} />);
    for (const name of ['Approve', 'Deny']) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
  });
});

describe('AssistantMessage with a task', () => {
  it('shows the timeline above a finished answer', () => {
    show(ANSWER);
    expect(screen.getByText('Calculated')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Write a new answer' })).toBeTruthy();
  });

  it('asks for approval while the task waits, with no actions until it is done', () => {
    const onDecide = vi.fn();
    show(
      {
        ...ANSWER,
        content: '',
        status: 'streaming',
        latencyMs: null,
        run: { id: RUN, status: 'awaiting_approval', steps: [calculated, saving] },
      },
      { onDecide },
    );
    expect(screen.getByText('Waiting for your approval: calculated')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onDecide).toHaveBeenCalledWith('approve');
    expect(screen.queryByRole('button', { name: 'Write a new answer' })).toBeNull();
    expect(screen.queryByText('Thinking…')).toBeNull();
  });

  it('keeps the card, busy, while the decision is sent', () => {
    show(
      {
        ...ANSWER,
        content: '',
        status: 'streaming',
        run: { id: RUN, status: 'awaiting_approval', steps: [saving] },
      },
      { streaming: true, busy: true, resuming: 'deny' },
    );
    expect(screen.getByRole('button', { name: 'Deny' }).hasAttribute('disabled')).toBe(true);
  });

  it('offers to carry on a task that paused between requests', () => {
    const onCarryOn = vi.fn();
    show(
      {
        ...ANSWER,
        status: 'streaming',
        run: { id: RUN, status: 'paused', steps: [calculated] },
      },
      { onCarryOn },
    );
    expect(screen.getByText('This task paused before it finished.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Carry on' }));
    expect(onCarryOn).toHaveBeenCalledOnce();
  });

  it('shows no card for a task that waited, once its answer ended', () => {
    show({
      ...ANSWER,
      status: 'cancelled',
      run: {
        id: RUN,
        status: 'cancelled',
        steps: [calculated, { ...saving, status: 'cancelled' }],
      },
    });
    expect(screen.queryByRole('region', { name: 'Approve this?' })).toBeNull();
    expect(screen.getByText('Stopped.')).toBeTruthy();
  });
});
