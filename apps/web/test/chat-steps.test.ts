import type { AnswerRun, RunStep } from '@nexus/shared';
import { describe, expect, it } from 'vitest';
import {
  onlyDenied,
  runInProgress,
  shown,
  stepJson,
  stepsDone,
  stepsGoneWrong,
  stepTitle,
  timelineLine,
} from '@/lib/chat/steps';

const step = (fields: Partial<RunStep> & Pick<RunStep, 'step'>): RunStep => ({
  kind: 'tool',
  status: 'succeeded',
  ...fields,
});

const run = (status: AnswerRun['status'], steps: RunStep[]): AnswerRun => ({
  id: '00000000-0000-4000-8000-0000000000f1',
  status,
  steps,
});

describe('the steps of a task, in words', () => {
  it('names each step by what it does', () => {
    expect(stepTitle(step({ step: 0, tool: 'calculator' }))).toBe('Calculator');
    expect(stepTitle(step({ step: 1, tool: 'search_documents' }))).toBe('Search your documents');
    expect(stepTitle(step({ step: 2, kind: 'plan' }))).toBe('Plan');
    expect(stepTitle(step({ step: 3, kind: 'check' }))).toBe('Check the answer');
    // A call to a name that is no tool.
    expect(stepTitle(step({ step: 4, tool: 'weather' }))).toBe('A tool called “weather”');
    expect(stepTitle(step({ step: 5, tool: 'search_web' }))).toBe('Search the web');
    expect(stepTitle(step({ step: 6, tool: 'read_web_page' }))).toBe('Read a web page');
  });

  it('sums up research on the web: the searches, then the pages read', () => {
    const steps = [
      step({ step: 0, tool: 'search_web' }),
      step({ step: 1, tool: 'read_web_page' }),
      step({ step: 2, tool: 'read_web_page' }),
      step({ step: 3, tool: 'search_web' }),
      step({ step: 4, tool: 'read_web_page', status: 'failed' }),
      step({ step: 5, kind: 'check' }),
    ];
    expect(stepsDone(steps)).toBe(
      'searched the web (2) · read a web page (2) · checked the answer',
    );
  });

  it('sums up what worked and what was denied, each once, in the order it first did', () => {
    const steps = [
      step({ step: 0, kind: 'plan' }),
      step({ step: 1, tool: 'search_documents' }),
      step({ step: 2, tool: 'calculator' }),
      step({ step: 3, tool: 'search_documents' }),
      step({ step: 4, tool: 'calculator', status: 'failed' }),
      step({ step: 5, tool: 'save_memory', status: 'denied' }),
      step({ step: 6, kind: 'check' }),
    ];
    expect(stepsDone(steps)).toBe(
      'planned · searched your documents (2) · calculated · you denied saving a memory · ' +
        'checked the answer',
    );
    expect(stepsGoneWrong(steps)).toBe(1);
  });

  it('says what a task is doing, or did', () => {
    const steps = [step({ step: 0, tool: 'calculator' })];
    expect(timelineLine(run('running', steps))).toBe('Working: calculated');
    expect(timelineLine(run('running', [step({ step: 0, status: 'running' })]))).toBe('Working');
    expect(
      timelineLine(
        run('awaiting_approval', [
          ...steps,
          step({ step: 1, tool: 'save_memory', status: 'awaiting_approval' }),
        ]),
      ),
    ).toBe('Waiting for your approval: calculated');
    expect(timelineLine(run('paused', steps))).toBe('Paused: calculated');
    expect(timelineLine(run('succeeded', steps))).toBe('Calculated');
    expect(timelineLine(run('cancelled', [step({ step: 0, status: 'cancelled' })]))).toBe(
      'Stopped before any step finished',
    );
    expect(timelineLine(run('failed', [step({ step: 0, status: 'failed' })]))).toBe(
      'No step finished',
    );
    expect(runInProgress(run('paused', steps))).toBe(true);
    expect(runInProgress(run('failed', steps))).toBe(false);
  });

  it('lays out what a step was given and gave back, and says when it was cut', () => {
    expect(stepJson({ expression: '2 + 2' })).toBe('{\n  "expression": "2 + 2"\n}');
    expect(stepJson('plain text')).toBe('plain text');
    expect(stepJson({ cut: true, start: '{"passages":[' })).toBe(
      '{"passages":[…\n(cut short: it was too long to keep)',
    );
    expect(shown({})).toBe(false);
    expect(shown(undefined)).toBe(false);
    expect(shown(null)).toBe(false);
    expect(shown([])).toBe(true);
    expect(shown({ value: '4' })).toBe(true);
    expect(shown(0)).toBe(true);
  });
});

describe('a step the user denied', () => {
  it('says so, rather than that nothing was done', () => {
    const denied = [
      step({ step: 0, tool: 'save_memory', status: 'denied' }),
      step({ step: 1, tool: 'add_to_knowledge_base', status: 'denied' }),
    ];
    expect(stepsDone(denied)).toBe(
      'you denied saving a memory · you denied adding to a knowledge base',
    );
    expect(timelineLine(run('succeeded', denied))).toBe(
      'You denied saving a memory · you denied adding to a knowledge base',
    );
    expect(onlyDenied(denied)).toBe(true);
    expect(onlyDenied([...denied, step({ step: 2, tool: 'calculator' })])).toBe(false);
  });
});
