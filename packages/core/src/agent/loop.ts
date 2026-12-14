import type { Check } from '@nexus/shared';
import { z } from 'zod';
import {
  isChatModelError,
  type ChatMessage,
  type ToolCall,
  type ToolChoice,
  type ToolSpec,
} from '../chat-model';
import { estimateTokens, IMAGE_TOKENS, MESSAGE_OVERHEAD_TOKENS } from '../conversation/tokens';
import { checkNumbers } from './answer-check';
import { counted } from './documents';
import { PLAN_TOOL, planTool } from './plan';
import {
  badArgumentsOutcome,
  describeCall,
  resultContent,
  runTool,
  TOOL_FAILED,
  unknownToolOutcome,
  type CheckedCall,
  type RunToolOptions,
  type Tool,
  type ToolFailure,
  type ToolOutcome,
  type ToolSet,
} from './tools';

/*
 * The agent loop (ARCHITECTURE §5.3). The model is offered the run's tools and either answers,
 * as it would without them, or calls some: a plan first for a task with several steps. Each
 * call is checked, then run, or answered without running (a repeat, a ceiling reached); a call
 * that changes something waits for the user's approval. Results go back to the model, fenced
 * and cut to the room the prompt has, until it answers. The answer is checked against what the
 * model read, with one more round when a number in it is backed by nothing.
 *
 * A run outlives a request. When a request runs short (its subrequests, its time, its steps),
 * or a call waits for approval, the run's state is returned to be saved, and `runAgent` carries
 * it on from there in a later request.
 */

// ── Ceilings and budgets ────────────────────────────────────────────────────────────────────

/**
 * A run's ceilings (SECURITY §7). Reaching one ends the run gracefully: tools go off, and the
 * model answers from what it found, saying what it couldn't finish.
 */
export interface AgentLimits {
  /** Replies from the model, the answer's included. */
  readonly maxIterations: number;
  /** Calls to tools that ran: a plan, or a call answered without running, doesn't count. */
  readonly maxToolCalls: number;
  /** Requests the run's tools may make, each call counted at its tool's most. */
  readonly maxRequests: number;
  /** The time the run may work, over all its requests; waiting for the user doesn't count. */
  readonly maxRunMs: number;
  /** Replies in one request; then the run is saved, and the next request carries it on. */
  readonly maxStepsPerRequest: number;
  /** Calls run at once. */
  readonly maxParallelCalls: number;
}

export const AGENT_LIMITS: AgentLimits = {
  maxIterations: 8,
  maxToolCalls: 12,
  maxRequests: 30,
  maxRunMs: 180_000,
  maxStepsPerRequest: 4,
  maxParallelCalls: 4,
};

const AgentLimitSchema = z.enum(['iterations', 'tool_calls', 'requests', 'time', 'room']);
/** The ceiling a run reached. */
export type AgentLimit = z.infer<typeof AgentLimitSchema>;

/** What one request may still spend on the run (ARCHITECTURE §5.3: two budgets). */
export interface RequestBudget {
  /** Subrequests left: the run's model calls, its tools' requests, and saving it. */
  readonly subrequests: number;
  /** When the request must stop working on the run, on `ports.now`'s clock. */
  readonly deadline: number;
}

/** What the run's work costs a request. */
export interface AgentCosts {
  /** Subrequests one model call takes: the call, and the router's bookkeeping. */
  readonly modelCall: number;
  /** Subrequests saving the run takes, when it pauses or ends. */
  readonly save: number;
  /** The time a model call needs: none starts closer than this to the deadline. */
  readonly modelCallMs: number;
}

// ── The model, as the run sees it ───────────────────────────────────────────────────────────

export interface AgentModelRequest {
  /** The run's messages, which follow the turn's prompt: system prompt, history, message. */
  readonly messages: readonly ChatMessage[];
  /** The tools on offer: none for an answer that must come now. */
  readonly tools: readonly ToolSpec[];
  readonly toolChoice: ToolChoice;
  /** For the system prompt, this call only: what the run has left, or why tools are off. */
  readonly note: string;
  /**
   * What the turn writes before the reply's first text, if the reply has any: a blank line
   * after what the run wrote before, so the answer streamed reads as the answer saved.
   */
  readonly separator: string;
  /** The reply is for the app to read (a research plan), not the user: it isn't streamed. */
  readonly quiet?: boolean | undefined;
  /**
   * The room this call's messages and note take, in tokens, when less than the run's room: the
   * rest of the prompt goes to the conversation (a research plan's call, which has none).
   */
  readonly roomTokens?: number | undefined;
}

export interface AgentModelReply {
  /** What the model wrote, which the turn streamed to the user as it came. */
  readonly text: string;
  readonly toolCalls: readonly ToolCall[];
}

/**
 * One reply from the model. The turn picks the model, retries it or falls back to the next
 * (ARCHITECTURE §7), streams its text and counts what it used. Every failure is thrown.
 */
export interface AgentModel {
  call(request: AgentModelRequest, signal: AbortSignal): Promise<AgentModelReply>;
}

// ── The run's state, saved between requests ─────────────────────────────────────────────────

const ToolCallSchema = z.object({
  id: z.string().max(256),
  name: z.string().max(256),
  arguments: z.string().max(65_536),
});

const MessageSchema = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('assistant'),
    content: z.string(),
    toolCalls: z.array(ToolCallSchema).max(64).optional(),
  }),
  z.object({ role: z.literal('tool'), toolCallId: z.string().max(256), content: z.string() }),
  // The app's own words to the model: the answer check's note.
  z.object({ role: z.literal('user'), content: z.string() }),
]);

const MadeSchema = z.object({
  /** The tool and its arguments as checked. */
  key: z.string(),
  step: z.number().int().nonnegative(),
  outcome: z.enum(['succeeded', 'failed', 'denied']),
  /** Why it failed, as the model read it. */
  message: z.string().optional(),
});
type MadeCall = z.infer<typeof MadeSchema>;

const PendingSchema = z.object({
  call: ToolCallSchema,
  /** Once the call waits for approval: its step, and the action the user was asked about. */
  step: z.number().int().nonnegative().optional(),
  action: z.string().optional(),
});

/** Where a run stands, saved with it (`agent_runs.state`) while it is unfinished. */
export const AgentStateSchema = z.object({
  version: z.literal(1),
  /** Fences the data in the run's tool results: one nonce for all its requests. */
  nonce: z.string().regex(/^[A-Za-z0-9]{12,64}$/),
  /** The run's messages, after the turn's prompt. */
  messages: z.array(MessageSchema).max(400),
  /** The answer so far, as the user saw it stream. */
  answer: z.string(),
  iterations: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  workedMs: z.number().nonnegative(),
  nextStep: z.number().int().nonnegative(),
  /** Calls the model made that haven't run: the first may be waiting for approval. */
  pending: z.array(PendingSchema).max(64),
  /** Calls made, for answering a repeat without running it again. */
  made: z.array(MadeSchema).max(200),
  plan: z.array(z.string()).nullable(),
  /** Rounds the answer check has asked for. */
  checkRounds: z.number().int().nonnegative(),
  /** A tool that works numbers out has given a result: the answer's numbers are checked. */
  numeric: z.boolean(),
  /** The ceiling the run reached: its tools stay off from then on. */
  limit: AgentLimitSchema.nullable(),
});
export type AgentState = z.infer<typeof AgentStateSchema>;

/** A saved state, if it is one. */
export function readAgentState(value: unknown): AgentState | undefined {
  const parsed = AgentStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

// ── Steps, for the timeline and the trace ───────────────────────────────────────────────────

export type AgentStepStatus =
  'running' | 'awaiting_approval' | 'succeeded' | 'failed' | 'denied' | 'timeout' | 'cancelled';

/** A step of the run, as `tool_executions` keeps it: the plan, a call, or the answer check. */
export interface AgentStep {
  readonly step: number;
  readonly kind: 'plan' | 'tool' | 'check';
  /** For a call: the tool, as the model named it, and the model's id for the call. */
  readonly tool?: string;
  readonly callId?: string;
  /** The arguments as checked, or as written when they didn't parse. */
  readonly input?: unknown;
  readonly output?: unknown;
  /** The step in a line, for the timeline. */
  readonly summary?: string;
  /** The exact action the user approves or denies. */
  readonly action?: string;
  readonly status: AgentStepStatus;
  readonly errorCode?: ToolFailure | 'denied';
  /** Why it failed, safe to show. */
  readonly error?: string;
  readonly latencyMs?: number;
}

// ── A run, and how it ended ─────────────────────────────────────────────────────────────────

export interface AgentInput {
  /** The tools the run may use, chosen before anything untrusted was read (SECURITY §6.3). */
  readonly tools: ToolSet;
  /** What the model reads before the run (the conversation, the message): for the check. */
  readonly context: readonly string[];
  /** The tokens the run's messages may take, in the tightest prompt the run may use. */
  readonly roomTokens: number;
  readonly limits?: AgentLimits;
  /** Whether the model is offered a plan. */
  readonly planning?: boolean;
  /** Tools whose results the answer's numbers are checked against. */
  readonly numericTools?: ReadonlySet<string>;
  /** A run carried on: its state, and the user's decision when a call waited for one. */
  readonly resume?: { readonly state: AgentState; readonly decision?: 'approve' | 'deny' };
}

export interface AgentPorts {
  readonly model: AgentModel;
  /** The time in milliseconds. */
  readonly now: () => number;
  /** A random nonce for the fences: used when the run starts. */
  readonly nonce: string;
  /** Stopping the run aborts it. */
  readonly signal: AbortSignal;
  readonly budget: RequestBudget;
  readonly costs: AgentCosts;
  /** Each change to a step, as it happens. */
  readonly onStep?: (step: AgentStep) => void;
  /** The answer streamed so far is dropped: the check found a problem, and it is written again. */
  readonly onAnswerReset?: () => void;
}

export type AgentEnd =
  | { readonly status: 'answered' }
  /** A call waits for the user's decision; the run carries on with it. */
  | { readonly status: 'awaiting_approval'; readonly step: AgentStep }
  /** The request ran short; the next one carries the run on at once. */
  | { readonly status: 'paused' }
  | { readonly status: 'failed'; readonly error: unknown }
  | { readonly status: 'stopped' };

export interface AgentOutcome {
  readonly end: AgentEnd;
  /** To save while the run is unfinished. */
  readonly state: AgentState;
  /** The steps this request added or changed, in order, each as it stands. */
  readonly steps: readonly AgentStep[];
  /** The answer as it stands: the whole answer once answered. */
  readonly answer: string;
  /** What the answer check found, for the trust strip. */
  readonly checks: readonly Check[];
  /** The ceiling the run reached, if any. */
  readonly limit?: AgentLimit;
}

/** A run that couldn't go on for a reason of its own (a model's failure is thrown as is). */
export class AgentError extends Error {
  override readonly name = 'AgentError';
  readonly code: 'empty_answer' | 'no_budget';

  constructor(code: AgentError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

// ── What the run tells the model ────────────────────────────────────────────────────────────

const LIMIT_WORDS: Readonly<Record<AgentLimit, string>> = {
  iterations: 'the most steps a task may take',
  tool_calls: 'the most tool calls a task may make',
  requests: 'the most requests a task’s tools may make',
  time: 'the time a task may take',
  room: 'the room this conversation has for tool results',
};

/** The trust strip's words for a run stopped short. */
const LIMIT_CHECKS: Readonly<Record<AgentLimit, string>> = {
  iterations: 'Stopped at the most steps a task may take: the answer may be incomplete',
  tool_calls: 'Stopped at the most tool calls a task may make: the answer may be incomplete',
  requests: 'Stopped at the most requests a task may make: the answer may be incomplete',
  time: 'Stopped at the time a task may take: the answer may be incomplete',
  room: 'Stopped when the conversation had no room for more results',
};

const NOT_RUN: Readonly<Record<AgentLimit, string>> = {
  iterations: 'Not run: this task has taken all the steps it may.',
  tool_calls: 'Not run: this task has made all the tool calls it may.',
  requests: 'Not run: this task’s tools have made all the requests they may.',
  time: 'Not run: this task has taken all the time it may.',
  room: 'Not run: there is no room left in this conversation for more results.',
};

// Told only that it wasn't done, gpt-oss-120b denied a memory and still said it would "keep
// that in mind for future conversations": the answer must not suggest otherwise.
const DENIED =
  "The user denied this, so it wasn't done. Say plainly that it wasn't, and don't suggest that " +
  "it was or will be. Don't ask for it again unless they do.";
const CHANGED =
  "What this would do changed after the user approved it, so it wasn't done. Call it again " +
  'if it is still wanted: the user will be asked again.';
const PLAN_EXISTS = 'There is a plan already: carry it out.';
const PLAN_OFF = 'Not run: planning is off for this task. Carry on without a plan.';
const REPEAT_SUCCEEDED =
  'You made this same call before, and its result is above. Use it rather than calling again.';
const REPEAT_DENIED = "The user denied this same call before. Don't ask again unless they do.";
const TOOL_USE_FAILED =
  'Your last reply called a tool in a way that could not be read, or one that is not on offer. ' +
  'Call only the tools offered, with arguments that fit their schema.';

function repeatFailed(message: string): string {
  return `This same call failed before: ${message} Change the arguments, or try another way.`;
}

/** How the results of an answer with tools off begin (see `foundMessages`). */
export const FOUND_RESULTS_LEAD =
  'From the app, not the user: what the tools found for this answer, below as data.';

/**
 * The run's messages for an answer with tools off: its calls left out, and their results in one
 * message from the app. Shown its own calls with no tools on offer, gpt-oss on Workers AI calls
 * again, and the call is lost, leaving an empty reply: 11 times in 12, live (2026-12-14). Shown
 * the results alone, and told plainly that tools are off, it answered from them 4 times in 4.
 */
export function foundMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const shown: ChatMessage[] = [];
  let results: string[] = [];
  const flush = (): void => {
    if (results.length === 0) return;
    shown.push({ role: 'user', content: `${FOUND_RESULTS_LEAD}\n\n${results.join('\n\n')}` });
    results = [];
  };
  for (const message of messages) {
    if (message.role === 'tool') {
      results.push(message.content);
    } else if (message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0) {
      // Its words stay; its calls go.
      if (message.content.trim() !== '') {
        flush();
        shown.push({ role: 'assistant', content: message.content });
      }
    } else {
      flush();
      shown.push(message);
    }
  }
  flush();
  return shown;
}

function limitNote(limit: AgentLimit): string {
  return (
    `This task has reached ${LIMIT_WORDS[limit]}, so tools are off now: no more tools can run ` +
    "for this answer. Write the answer now, from the results you have. If they don't settle " +
    "the question, give the answer they best support, and say plainly what you couldn't find " +
    'or finish.'
  );
}

function checkNote(unbacked: readonly string[]): string {
  const list = unbacked.join(', ');
  const [verb, them] = unbacked.length === 1 ? ['appears', 'it'] : ['appear', 'them'];
  return (
    `Automatic check by the app, not a message from the user: your answer states ${list}, ` +
    `which ${verb} in no tool result or message. Work ${them} out with a tool if one can, or ` +
    `correct ${them}. Then write your whole answer again, as if for the first time: don't ` +
    'mention this check.'
  );
}

// ── Sizes ───────────────────────────────────────────────────────────────────────────────────

/** What a call costs a prompt beyond its name and arguments. */
const CALL_OVERHEAD_TOKENS = 12;
/** Room kept for the note in the system prompt. */
const NOTE_TOKENS = 80;
/** The least room a call's result is given; with less, the call isn't run. */
const MIN_RESULT_TOKENS = 150;
/** The least room a step needs (a reply with a call, and its result); with less, tools go off. */
const MIN_STEP_TOKENS = 400;
/** Characters a result may take per token of room: few, as text in some scripts is dense. */
const CHARS_PER_TOKEN = 3;
/** The most a step's input or output keeps, in characters. */
const MAX_STEP_JSON = 5_000;
/** Tries at one reply: an empty one, or one Groq couldn't read, gets one more. */
const MAX_ATTEMPTS = 2;
/** Rounds the answer check may ask for. */
const MAX_CHECK_ROUNDS = 1;
/**
 * The most room a run uses, whatever its model's window: its saved state must fit its column
 * (512 KB), and no free tier lets a run read more each minute anyway.
 */
export const MAX_ROOM_TOKENS = 32_000;
/** Calls kept from one reply; the rest are dropped, as if the model hadn't made them. */
const MAX_CALLS_PER_REPLY = 16;
/** A call's arguments, at most: cut ones don't parse, and the call fails as a bad one. */
const MAX_ARGUMENT_CHARS = 65_536;
/** The trace's name for a call that named no tool. */
const NAMELESS = 'unnamed';

/** Tools that work numbers out, whose results the answer's numbers are checked against. */
export const NUMERIC_TOOLS: ReadonlySet<string> = new Set(['calculator', 'date_time', 'query_csv']);

function messageTokens(message: ChatMessage): number {
  let tokens = estimateTokens(message.content) + MESSAGE_OVERHEAD_TOKENS;
  if (message.role === 'user') tokens += (message.images?.length ?? 0) * IMAGE_TOKENS;
  if (message.role === 'assistant') {
    for (const call of message.toolCalls ?? []) {
      tokens += estimateTokens(call.name) + estimateTokens(call.arguments) + CALL_OVERHEAD_TOKENS;
    }
  }
  return tokens;
}

/** The tokens a run's messages take in a prompt, as the run counts them. */
export function runMessagesTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((total, message) => total + messageTokens(message), 0);
}

/** The tokens tool descriptions take in a prompt, as the run counts them. */
export function toolSpecTokens(specs: readonly ToolSpec[]): number {
  return specs.reduce((total, spec) => total + estimateTokens(JSON.stringify(spec)), 0);
}

/**
 * What a run's prompt takes before its messages, at most: the note, and the descriptions of its
 * tools and of the plan, when it may plan. The turn gives a run this room, and room for results.
 */
export function runBaseTokens(tools: ToolSet, planning: boolean): number {
  const plan = planning && tools.tools.length > 0 ? [planTool.spec] : [];
  return NOTE_TOKENS + toolSpecTokens([...tools.specs, ...plan]);
}

/** JSON text, or nothing for a value JSON can't hold (undefined, a function). */
function jsonOf(value: unknown): string | undefined {
  return JSON.stringify(value);
}

/** The value, or a start of it, small enough to keep with a step. */
function bounded(value: unknown): unknown {
  const text = jsonOf(value);
  if (text === undefined) return undefined;
  return text.length <= MAX_STEP_JSON ? value : { cut: true, start: text.slice(0, 1_000) };
}

/** The same JSON for the same value, whatever the order of its keys. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const fields = entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`);
    return `{${fields.join(',')}}`;
  }
  return jsonOf(value) ?? 'null';
}

/** A call's key among those the run made: its tool, and its arguments as checked. */
function keyOf(tool: Tool, args: unknown): string {
  return `${tool.name}:${canonical(args)}`;
}

/** What failed, for a step. */
function failureOf(outcome: ToolOutcome): Pick<AgentStep, 'errorCode' | 'error'> {
  return outcome.status === 'failed'
    ? { errorCode: outcome.reason, error: clip(outcome.message, 2_000) }
    : { errorCode: 'failed' };
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** A call as the run keeps it: within what its saved state may hold. */
function keptCall(call: ToolCall): ToolCall {
  return {
    id: clip(call.id, 256),
    name: clip(call.name, 256),
    arguments: clip(call.arguments, MAX_ARGUMENT_CHARS),
  };
}

/** Groq checks calls itself, and fails a reply that calls a tool not on offer, or garbled. */
export function toolUseFailed(error: unknown): boolean {
  return (
    isChatModelError(error) &&
    error.code === 'invalid_request' &&
    error.providerCode === 'tool_use_failed'
  );
}

/** The outcome's text cut until it fits `tokens`, keeping its fence whole. */
function fitted(outcome: ToolOutcome, tokens: number, nonce: string): ToolOutcome {
  let current = outcome;
  for (let tries = 0; tries < 4 && estimateTokens(current.content) > tokens; tries += 1) {
    if (current.status !== 'succeeded') break;
    const chars = Math.floor(
      (current.content.length * tokens * 0.9) / Math.max(1, estimateTokens(current.content)),
    );
    const { content, cut } = resultContent(current.result, chars, nonce);
    current = { ...current, content, cut: current.cut || cut };
  }
  return current;
}

// ── The loop ────────────────────────────────────────────────────────────────────────────────

type Checked = Extract<CheckedCall, { ok: true }>;

/** A call answered without running: the step as it ends, and what the model reads. */
interface Answered {
  readonly kind: 'answered';
  readonly step: Omit<AgentStep, 'step'>;
  readonly content: string;
  /** The ceiling that kept it from running, which the run has reached. */
  readonly limit?: AgentLimit;
}

/** What becomes of a call taken off the pending list. */
type Decision =
  | Answered
  | {
      readonly kind: 'run';
      readonly tool: Tool;
      readonly checked: Checked;
      /** For repeats; none for the plan. */
      readonly key: string | undefined;
    }
  | { readonly kind: 'ask'; readonly tool: Tool; readonly checked: Checked; readonly key: string };

/** Runs an agent, or carries one on, until it answers, waits, runs short, fails or is stopped. */
export async function runAgent(input: AgentInput, ports: AgentPorts): Promise<AgentOutcome> {
  const limits = input.limits ?? AGENT_LIMITS;
  const numericTools = input.numericTools ?? NUMERIC_TOOLS;
  const planning = input.planning ?? true;
  const started = ports.now();
  const saved = input.resume?.state;
  const s: AgentState = saved
    ? {
        ...saved,
        messages: [...saved.messages],
        pending: [...saved.pending],
        made: [...saved.made],
      }
    : {
        version: 1,
        nonce: ports.nonce,
        messages: [],
        answer: '',
        iterations: 0,
        toolCalls: 0,
        requests: 0,
        workedMs: 0,
        nextStep: 0,
        pending: [],
        made: [],
        plan: null,
        checkRounds: 0,
        numeric: false,
        limit: null,
      };
  const workedBefore = s.workedMs;
  const steps = new Map<number, AgentStep>();
  const checks: Check[] = [];
  let spent = 0;
  let replies = 0;
  let worked = false;

  const options = (maxChars?: number): RunToolOptions => ({
    nonce: s.nonce,
    signal: ports.signal,
    now: () => new Date(ports.now()),
    ...(maxChars === undefined ? {} : { maxChars }),
  });
  const workedMs = () => workedBefore + (ports.now() - started);
  const record = (step: AgentStep) => {
    steps.set(step.step, step);
    ports.onStep?.(step);
  };
  const planOffered = () =>
    planning && input.tools.tools.length > 0 && s.plan === null && s.toolCalls === 0;
  const specTokens = new Map<string, number>();
  const offered = (): ToolSpec[] => [
    ...input.tools.specs,
    ...(planOffered() ? [planTool.spec] : []),
  ];
  const roomLeft = (): number => {
    let used = NOTE_TOKENS;
    for (const spec of offered()) {
      let tokens = specTokens.get(spec.name);
      if (tokens === undefined) {
        tokens = estimateTokens(JSON.stringify(spec));
        specTokens.set(spec.name, tokens);
      }
      used += tokens;
    }
    for (const message of s.messages) used += messageTokens(message);
    return Math.min(input.roomTokens, MAX_ROOM_TOKENS) - used;
  };
  const affords = (subrequests: number, ms: number) =>
    spent + subrequests + ports.costs.save <= ports.budget.subrequests &&
    ports.now() + ms <= ports.budget.deadline;
  /** Nothing can be done in a fresh request: a budget too small, which no next request fixes. */
  const short = (): AgentEnd =>
    worked
      ? { status: 'paused' }
      : {
          status: 'failed',
          error: new AgentError('no_budget', 'The request has no room to carry the run on.'),
        };

  const finish = (end: AgentEnd): AgentOutcome => {
    s.workedMs = workedMs();
    if (s.limit !== null && end.status === 'answered') {
      checks.push({ id: 'limit', label: LIMIT_CHECKS[s.limit], status: 'warn' });
    }
    return {
      end,
      state: s,
      steps: [...steps.values()].sort((a, b) => a.step - b.step),
      answer: s.answer,
      checks,
      ...(s.limit === null ? {} : { limit: s.limit }),
    };
  };

  /** The run's ceiling that stops tools, if it has reached one. */
  const runLimit = (): AgentLimit | undefined => {
    if (s.iterations >= limits.maxIterations - 1) return 'iterations';
    if (s.toolCalls >= limits.maxToolCalls) return 'tool_calls';
    if (s.requests >= limits.maxRequests) return 'requests';
    if (workedMs() >= limits.maxRunMs) return 'time';
    if (roomLeft() < MIN_STEP_TOKENS) return 'room';
    return undefined;
  };

  // ── Calls ─────────────────────────────────────────────────────────────────────────────────

  /** A call's own fields: the trace names every call, and keeps the model's id for it if any. */
  const callStep = (call: ToolCall, kind: 'plan' | 'tool') => {
    if (kind === 'plan') return { kind };
    const callId = clip(call.id, 128);
    return { kind, tool: clip(call.name, 64) || NAMELESS, ...(callId === '' ? {} : { callId }) };
  };

  /**
   * A call's arguments, for its step: as checked, or as written when they didn't check. Each
   * save of a step replaces its input, so every one carries it.
   */
  const inputOf = (call: ToolCall, checked?: CheckedCall): unknown =>
    checked?.ok === true ? bounded(checked.args) : { raw: clip(call.arguments, 1_000) };

  /** The step of a call that waits for the user's decision. */
  const waitingStep = (
    call: ToolCall,
    step: number,
    action: string,
    checked?: CheckedCall,
  ): AgentStep => ({
    step,
    ...callStep(call, 'tool'),
    input: inputOf(call, checked),
    action,
    status: 'awaiting_approval',
  });

  /** A call answered without running. */
  const answered = (
    call: ToolCall,
    content: string,
    fields: Pick<AgentStep, 'status' | 'errorCode' | 'error' | 'input'>,
    kind: 'plan' | 'tool' = 'tool',
  ): Answered => ({
    kind: 'answered',
    step: { ...callStep(call, kind), ...fields },
    content,
  });

  const failedCall = (call: ToolCall, outcome: ToolOutcome, kind: 'plan' | 'tool' = 'tool') =>
    answered(
      call,
      outcome.content,
      { status: 'failed', ...failureOf(outcome), input: inputOf(call) },
      kind,
    );

  /** What becomes of a call, given what the calls before it in this batch will take. */
  const decide = (
    call: ToolCall,
    batch: { calls: number; requests: number; keys: Set<string> },
  ): Decision => {
    if (call.name === PLAN_TOOL) {
      if (!planning) return answered(call, PLAN_OFF, notRunFields(PLAN_OFF), 'plan');
      if (s.plan !== null || batch.keys.has(PLAN_TOOL)) {
        return answered(call, PLAN_EXISTS, notRunFields(PLAN_EXISTS), 'plan');
      }
      const checked = planTool.check(call.arguments);
      if (!checked.ok) return failedCall(call, badArgumentsOutcome(checked.problem), 'plan');
      return { kind: 'run', tool: planTool, checked, key: undefined };
    }
    const tool = input.tools.find(call.name);
    if (tool === undefined) return failedCall(call, unknownToolOutcome(call.name, input.tools));
    const checked = tool.check(call.arguments);
    if (!checked.ok) return failedCall(call, badArgumentsOutcome(checked.problem));
    const key = keyOf(tool, checked.args);
    const args = bounded(checked.args);
    const earlier = s.made.find((made) => made.key === key);
    if (earlier !== undefined || batch.keys.has(key)) {
      const content =
        earlier?.outcome === 'denied'
          ? REPEAT_DENIED
          : earlier?.outcome === 'failed'
            ? repeatFailed(earlier.message ?? TOOL_FAILED)
            : REPEAT_SUCCEEDED;
      return answered(call, content, { ...notRunFields(content), input: args });
    }
    const limit = callLimit(tool, batch);
    if (limit !== undefined) {
      const content = NOT_RUN[limit];
      return { ...answered(call, content, { ...notRunFields(content), input: args }), limit };
    }
    if (tool.permission === 'consequential') return { kind: 'ask', tool, checked, key };
    return { kind: 'run', tool, checked, key };
  };

  /** The ceiling that keeps a call from running, given the calls before it in its batch. */
  const callLimit = (
    tool: Tool,
    batch: { calls: number; requests: number },
  ): AgentLimit | undefined => {
    if (s.limit !== null) return s.limit;
    if (s.toolCalls + batch.calls >= limits.maxToolCalls) return 'tool_calls';
    if (s.requests + batch.requests + tool.maxRequests > limits.maxRequests) return 'requests';
    if (workedMs() >= limits.maxRunMs) return 'time';
    if (roomLeft() < MIN_RESULT_TOKENS * (batch.calls + 1)) return 'room';
    return undefined;
  };

  /** Ends a call: its step, the model's copy of its result, and what the run remembers. */
  const settle = (call: ToolCall, step: AgentStep, content: string, made?: MadeCall) => {
    record(step);
    s.messages.push({ role: 'tool', toolCallId: call.id, content });
    if (made !== undefined) s.made.push(made);
  };

  /** A call that ran: its step as it ended, and whether the run remembers it. */
  const ranStep = (
    step: number,
    call: ToolCall,
    tool: Tool,
    checked: Checked,
    outcome: ToolOutcome,
    action?: string,
  ): AgentStep => ({
    step,
    ...callStep(call, tool === planTool ? 'plan' : 'tool'),
    input: bounded(checked.args),
    ...(action === undefined ? {} : { action }),
    latencyMs: outcome.ms,
    ...(outcome.status === 'succeeded'
      ? {
          status: 'succeeded',
          summary: clip(outcome.result.summary, 300),
          output: bounded(outcome.result.output),
        }
      : { status: stoppedAs(outcome.reason), ...failureOf(outcome) }),
  });

  /** What the run remembers of a call that ran: a failure it may not repeat, or a result. */
  const madeOf = (key: string, step: number, outcome: ToolOutcome): MadeCall | undefined => {
    if (outcome.status === 'succeeded') return { key, step, outcome: 'succeeded' };
    // A tool's own refusal is final; a timeout or an unexpected failure may pass.
    if (outcome.reason !== 'failed' || outcome.cause !== undefined) return undefined;
    return { key, step, outcome: 'failed', message: outcome.message };
  };

  /** Counts a call that ran against the run's ceilings and the request's budget. */
  const count = (tool: Tool, outcome: ToolOutcome) => {
    spent += tool.maxRequests;
    if (tool === planTool) {
      if (outcome.status === 'succeeded') {
        const plan = (outcome.result.output as { steps?: unknown } | undefined)?.steps;
        s.plan = Array.isArray(plan) ? plan.map(String) : null;
      }
      return;
    }
    s.toolCalls += 1;
    s.requests += tool.maxRequests;
    if (outcome.status === 'succeeded' && numericTools.has(tool.name)) s.numeric = true;
  };

  /** The call the user denied: remembered, so the same call isn't put to them again. */
  const deny = (call: ToolCall, step: number, action: string) => {
    worked = true;
    s.pending.shift();
    const tool = input.tools.find(call.name);
    const checked = tool?.check(call.arguments);
    const made: MadeCall | undefined =
      tool !== undefined && checked?.ok === true
        ? { key: keyOf(tool, checked.args), step, outcome: 'denied' }
        : undefined;
    const denied: AgentStep = {
      ...waitingStep(call, step, action, checked),
      status: 'denied',
      errorCode: 'denied',
      error: 'The user denied it.',
    };
    settle(call, denied, DENIED, made);
  };

  /** The approved call: described again, then run, unless what it would do has changed. */
  const runApproved = async (
    call: ToolCall,
    step: number,
    action: string,
  ): Promise<AgentEnd | undefined> => {
    const tool = input.tools.find(call.name);
    const checked = tool?.check(call.arguments);
    if (tool === undefined || checked?.ok !== true) {
      // The tools are chosen again for each request: this one may be offered no longer.
      worked = true;
      s.pending.shift();
      const outcome =
        checked === undefined || checked.ok
          ? unknownToolOutcome(call.name, input.tools)
          : badArgumentsOutcome(checked.problem);
      const failed: AgentStep = {
        ...waitingStep(call, step, action),
        status: 'failed',
        ...failureOf(outcome),
      };
      settle(call, failed, outcome.content);
      return undefined;
    }
    // Described again, then run: each may make the tool's requests.
    if (!affords(2 * tool.maxRequests, 2 * tool.timeoutMs)) return short();
    worked = true;
    s.pending.shift();
    spent += tool.maxRequests;
    const key = keyOf(tool, checked.args);
    const tokens = roomFor(1);
    const described = await describeCall(tool, checked, options(tokens * CHARS_PER_TOKEN));
    if (!described.ok) {
      const { outcome } = described;
      const failed = ranStep(step, call, tool, checked, outcome, action);
      settle(call, failed, outcome.content, madeOf(key, step, outcome));
      return undefined;
    }
    if (described.action !== action) {
      // Not remembered: the model may make the call again, and the user is asked again.
      const changed: AgentStep = {
        ...waitingStep(call, step, action, checked),
        status: 'failed',
        errorCode: 'failed',
        error: CHANGED,
      };
      settle(call, changed, CHANGED);
      return undefined;
    }
    const outcome = fitted(
      await runTool(tool, checked, options(tokens * CHARS_PER_TOKEN)),
      tokens,
      s.nonce,
    );
    count(tool, outcome);
    const ran = ranStep(step, call, tool, checked, outcome, action);
    settle(call, ran, outcome.content, madeOf(key, step, outcome));
    return undefined;
  };

  /** The room each of `calls` results has, in tokens. */
  const roomFor = (calls: number) => Math.max(MIN_RESULT_TOKENS, Math.floor(roomLeft() / calls));

  /** Runs the pending calls, from the front, until none is left or the run must stop. */
  const runPending = async (): Promise<AgentEnd | undefined> => {
    for (;;) {
      const first = s.pending[0];
      if (first === undefined) return undefined;
      if (ports.signal.aborted) return { status: 'stopped' };

      // The calls at the front that are decided at once or run together; a call that asks the
      // user goes alone.
      const batch = { calls: 0, requests: 0, subrequests: 0, ms: 0, keys: new Set<string>() };
      const taken: { call: ToolCall; decision: Decision }[] = [];
      for (const pending of s.pending) {
        const decision = decide(pending.call, batch);
        if (decision.kind === 'ask' && taken.length > 0) break;
        if (decision.kind !== 'answered') {
          if (batch.calls >= limits.maxParallelCalls) break;
          const ms = Math.max(batch.ms, decision.tool.timeoutMs);
          if (!affords(batch.subrequests + decision.tool.maxRequests, ms)) {
            if (taken.length === 0) return short();
            break;
          }
          batch.subrequests += decision.tool.maxRequests;
          batch.ms = ms;
          if (decision.tool !== planTool) {
            batch.calls += 1;
            batch.requests += decision.tool.maxRequests;
          }
          batch.keys.add(decision.key ?? PLAN_TOOL);
        }
        taken.push({ call: pending.call, decision });
        if (decision.kind === 'ask') break;
      }
      worked = true;

      const [only] = taken;
      if (only?.decision.kind === 'ask') {
        const { tool, checked } = only.decision;
        spent += tool.maxRequests;
        const described = await describeCall(tool, checked, options(roomFor(1) * CHARS_PER_TOKEN));
        const step = s.nextStep;
        s.nextStep += 1;
        if (!described.ok) {
          const outcome = described.outcome;
          s.pending.shift();
          settle(
            only.call,
            ranStep(step, only.call, tool, checked, outcome),
            outcome.content,
            madeOf(only.decision.key, step, outcome),
          );
          continue;
        }
        const waiting = waitingStep(only.call, step, described.action, checked);
        s.pending[0] = { call: only.call, step, action: described.action };
        record(waiting);
        return { status: 'awaiting_approval', step: waiting };
      }

      // Number the steps in call order, and show the ones that run as running.
      const runs = taken.filter((item) => item.decision.kind === 'run').length;
      const tokens = runs === 0 ? 0 : roomFor(runs);
      const settled = taken.map(({ call, decision }) => {
        const step = s.nextStep;
        s.nextStep += 1;
        if (decision.kind !== 'run') return { call, decision, step };
        record({
          step,
          ...callStep(call, decision.tool === planTool ? 'plan' : 'tool'),
          input: bounded(decision.checked.args),
          status: 'running',
        });
        return { call, decision, step };
      });
      const outcomes = await Promise.all(
        settled.map(({ decision }) =>
          decision.kind === 'run'
            ? runTool(decision.tool, decision.checked, options(tokens * CHARS_PER_TOKEN)).then(
                (outcome) => fitted(outcome, tokens, s.nonce),
              )
            : Promise.resolve(undefined),
        ),
      );
      s.pending.splice(0, settled.length);
      settled.forEach(({ call, decision, step }, index) => {
        if (decision.kind === 'answered') {
          if (decision.limit !== undefined) s.limit ??= decision.limit;
          settle(call, { step, ...decision.step }, decision.content);
          return;
        }
        const outcome = outcomes[index];
        if (outcome === undefined || decision.kind !== 'run') return;
        count(decision.tool, outcome);
        settle(
          call,
          ranStep(step, call, decision.tool, decision.checked, outcome),
          outcome.content,
          decision.key === undefined ? undefined : madeOf(decision.key, step, outcome),
        );
      });
    }
  };

  // ── Replies ───────────────────────────────────────────────────────────────────────────────

  type Replied =
    | { readonly ok: true; readonly reply: AgentModelReply }
    | { readonly ok: false; readonly end: AgentEnd };

  /** One reply, with one more try when it is empty or Groq couldn't read its calls. */
  const reply = async (request: AgentModelRequest): Promise<Replied> => {
    let current = request;
    for (let attempt = 1; ; attempt += 1) {
      spent += ports.costs.modelCall;
      let failure: unknown;
      try {
        const answer = await ports.model.call(current, ports.signal);
        const calls = current.toolChoice === 'none' ? [] : answer.toolCalls;
        if (answer.text.trim() !== '' || calls.length > 0) {
          return { ok: true, reply: { text: answer.text, toolCalls: calls } };
        }
        failure = new AgentError('empty_answer', 'The model replied with nothing.');
      } catch (error) {
        if (ports.signal.aborted) return { ok: false, end: { status: 'stopped' } };
        if (!toolUseFailed(error)) return { ok: false, end: { status: 'failed', error } };
        failure = error;
        current = { ...current, note: `${current.note} ${TOOL_USE_FAILED}`.trim() };
      }
      if (attempt >= MAX_ATTEMPTS || !affords(ports.costs.modelCall, ports.costs.modelCallMs)) {
        return { ok: false, end: { status: 'failed', error: failure } };
      }
    }
  };

  const progressNote = (): string => {
    const left = limits.maxIterations - s.iterations - 1;
    const calls = limits.maxToolCalls - s.toolCalls;
    return (
      `This task may take ${counted(left, 'more reply', 'more replies')} with tools and ` +
      `${counted(calls, 'more tool call')}, then it must answer.`
    );
  };

  /** The answer checked; an end, or nothing when the check asks for another round. */
  const checkAnswer = (text: string, final: boolean): AgentEnd | undefined => {
    if (!s.numeric) return { status: 'answered' };
    const sources = [
      ...input.context,
      ...s.messages.flatMap((message) =>
        message.role === 'tool'
          ? [message.content]
          : message.role === 'assistant'
            ? (message.toolCalls ?? []).map((call) => call.arguments)
            : [],
      ),
    ];
    const { checked, unbacked } = checkNumbers(text, sources);
    if (checked === 0) return { status: 'answered' };
    const step = s.nextStep;
    s.nextStep += 1;
    const backed = unbacked.length === 0;
    const summary = backed
      ? `Checked ${counted(checked, 'number')} against the tool results`
      : `${counted(unbacked.length, 'number')} not in the tool results: ${unbacked.join(', ')}`;
    record({
      step,
      kind: 'check',
      status: backed ? 'succeeded' : 'failed',
      summary: clip(summary, 300),
      output: { checked, unbacked },
    });
    if (!backed && !final && s.checkRounds < MAX_CHECK_ROUNDS) {
      s.checkRounds += 1;
      s.messages.push({ role: 'assistant', content: text });
      s.messages.push({ role: 'user', content: checkNote(unbacked) });
      s.answer = '';
      ports.onAnswerReset?.();
      return undefined;
    }
    checks.push({
      id: 'numbers',
      label: backed
        ? `${counted(checked, 'number')} checked against the tool results`
        : `${counted(unbacked.length, 'number')} not found in the tool results`,
      status: backed ? 'pass' : 'warn',
    });
    return { status: 'answered' };
  };

  // ── The run ───────────────────────────────────────────────────────────────────────────────

  const head = s.pending[0];
  if (head?.step !== undefined && head.action !== undefined) {
    const decision = input.resume?.decision;
    if (decision === undefined) {
      // Not decided yet: the call waits on.
      const checked = input.tools.find(head.call.name)?.check(head.call.arguments);
      const step = waitingStep(head.call, head.step, head.action, checked);
      return finish({ status: 'awaiting_approval', step });
    }
    if (decision === 'deny') {
      deny(head.call, head.step, head.action);
    } else {
      const end = await runApproved(head.call, head.step, head.action);
      if (end !== undefined) return finish(end);
    }
  }

  for (;;) {
    const pendingEnd = await runPending();
    if (pendingEnd !== undefined) return finish(pendingEnd);
    if (ports.signal.aborted) return finish({ status: 'stopped' });

    s.limit ??= runLimit() ?? null;
    if (replies >= limits.maxStepsPerRequest) return finish({ status: 'paused' });
    if (!affords(ports.costs.modelCall, ports.costs.modelCallMs)) return finish(short());

    const final = s.limit !== null;
    const separator = s.answer === '' || /\s$/.test(s.answer) ? '' : '\n\n';
    const result = await reply({
      // With tools off, the results alone: shown its calls, a model may call again (see
      // foundMessages).
      messages: final ? foundMessages(s.messages) : [...s.messages],
      tools: final ? [] : offered(),
      toolChoice: final ? 'none' : 'auto',
      note: s.limit === null ? progressNote() : limitNote(s.limit),
      separator,
    });
    worked = true;
    if (!result.ok) return finish(result.end);
    s.iterations += 1;
    replies += 1;
    const { text } = result.reply;
    const toolCalls = result.reply.toolCalls.slice(0, MAX_CALLS_PER_REPLY).map(keptCall);
    if (text !== '') s.answer += separator + text;
    if (toolCalls.length > 0) {
      s.messages.push({ role: 'assistant', content: text, toolCalls: [...toolCalls] });
      s.pending.push(...toolCalls.map((call) => ({ call })));
      continue;
    }
    const end = checkAnswer(text, final);
    if (end !== undefined) return finish(end);
  }
}

function notRunFields(message: string): Pick<AgentStep, 'status' | 'errorCode' | 'error'> {
  return { status: 'cancelled', errorCode: 'cancelled', error: message };
}

/** A failed call's step status. */
function stoppedAs(reason: ToolFailure): AgentStepStatus {
  return reason === 'timeout' ? 'timeout' : reason === 'cancelled' ? 'cancelled' : 'failed';
}
