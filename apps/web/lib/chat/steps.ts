import type { AnswerRun, RunStep } from '@nexus/shared';

/** Each tool by what it does, as a step of the timeline names it. */
const TOOL_TITLES: Readonly<Record<string, string>> = {
  calculator: 'Calculator',
  date_time: 'Dates and times',
  search_documents: 'Search your documents',
  summarize_document: 'Read a whole document',
  search_web: 'Search the web',
  read_web_page: 'Read a web page',
  query_csv: 'Query a CSV file',
  explain_code: 'Read the code',
  save_memory: 'Save to your memory',
  add_to_knowledge_base: 'Add to a knowledge base',
};

/** What a step did, in the past tense, for the timeline's line. */
const DONE: Readonly<Record<string, string>> = {
  plan: 'planned',
  check: 'checked the answer',
  calculator: 'calculated',
  date_time: 'worked out dates',
  search_documents: 'searched your documents',
  summarize_document: 'read a document',
  search_web: 'searched the web',
  read_web_page: 'read a web page',
  query_csv: 'queried a CSV file',
  explain_code: 'read the code',
  save_memory: 'saved a memory',
  add_to_knowledge_base: 'added to a knowledge base',
};

/** What a call the user denied would have done; only calls that change things ask. */
const DENIED: Readonly<Record<string, string>> = {
  save_memory: 'you denied saving a memory',
  add_to_knowledge_base: 'you denied adding to a knowledge base',
};

/** The step's name in the timeline: "Calculator", "Plan", "Check the answer". */
export function stepTitle(step: RunStep): string {
  if (step.kind === 'plan') return 'Plan';
  if (step.kind === 'check') return 'Check the answer';
  const tool = step.tool ?? '';
  return TOOL_TITLES[tool] ?? `A tool called “${tool}”`;
}

/** Where a step stands, in words for a screen reader. */
export const STEP_STATUS_TEXT: Readonly<Record<RunStep['status'], string>> = {
  running: 'running',
  awaiting_approval: 'waiting for your approval',
  succeeded: 'done',
  failed: 'failed',
  denied: 'denied',
  timeout: 'took too long',
  cancelled: 'cancelled',
};

/** The task hasn't ended: it works, or waits for the user or for its next request. */
export function runInProgress(run: AnswerRun): boolean {
  return run.status !== 'succeeded' && run.status !== 'failed' && run.status !== 'cancelled';
}

/**
 * What the task did, in a line: "searched your documents (2) · calculated · checked the
 * answer". Each kind of step that worked counts once, in the order it first did, and so does
 * each the user denied; steps that failed or are still running are left to the list.
 */
export function stepsDone(steps: readonly RunStep[]): string {
  const parts = new Map<string, { text: string; count: number }>();
  for (const step of steps) {
    if (step.status !== 'succeeded' && step.status !== 'denied') continue;
    const tool = step.kind === 'tool' ? (step.tool ?? '') : step.kind;
    const key = `${step.status} ${tool}`;
    const text =
      step.status === 'denied'
        ? (DENIED[tool] ?? 'you denied a step')
        : (DONE[tool] ?? `used “${tool}”`);
    const part = parts.get(key);
    if (part) part.count += 1;
    else parts.set(key, { text, count: 1 });
  }
  return [...parts.values()]
    .map(({ text, count }) => (count > 1 ? `${text} (${String(count)})` : text))
    .join(' · ');
}

/** Every step that ended was one the user denied. */
export function onlyDenied(steps: readonly RunStep[]): boolean {
  return (
    steps.some((step) => step.status === 'denied') &&
    !steps.some((step) => step.status === 'succeeded')
  );
}

/** How many steps went wrong: failed, took too long, or were cut short. */
export function stepsGoneWrong(steps: readonly RunStep[]): number {
  return steps.filter((step) => step.status === 'failed' || step.status === 'timeout').length;
}

/** The timeline's line: what the task is doing, and what it did. */
export function timelineLine(run: AnswerRun): string {
  const done = stepsDone(run.steps);
  const lead: Partial<Record<AnswerRun['status'], string>> = {
    planning: 'Working',
    running: 'Working',
    awaiting_approval: 'Waiting for your approval',
    paused: 'Paused',
  };
  const status = lead[run.status];
  if (status !== undefined) return done === '' ? status : `${status}: ${done}`;
  if (done !== '') return done.charAt(0).toUpperCase() + done.slice(1);
  return run.status === 'cancelled' ? 'Stopped before any step finished' : 'No step finished';
}

/** The JSON a step was given or gave back, laid out to read; a cut value says it was cut. */
export function stepJson(value: unknown): string {
  if (isCut(value)) return `${value.start}…\n(cut short: it was too long to keep)`;
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

/** What the server keeps of a value too long to keep whole (`{ cut: true, start }`). */
function isCut(value: unknown): value is { readonly cut: true; readonly start: string } {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.cut === true && typeof record.start === 'string';
}

/** Something to show: not nothing, and not an empty object. */
export function shown(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'object' && !Array.isArray(value)) return Object.keys(value).length > 0;
  return true;
}
